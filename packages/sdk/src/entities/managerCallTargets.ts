import { firstValueFrom, type ObservedValueOf } from 'rxjs'
import { isAddressEqual, parseAbi } from 'viem'
import type { Centrifuge } from '../Centrifuge.js'
import type { HexString } from '../types/index.js'
import type { CentrifugeId, PoolId } from '../utils/types.js'
import type { ManagerCallTargetKind } from './managerCallDescription.js'

/**
 * The registry keys of the singleton contracts a manager call can target, each with its kind. Every transfer hook is
 * a `BaseTransferHook` and reads one payload.
 */
const SINGLETON_KINDS: Record<string, ManagerCallTargetKind> = {
  navManager: 'navManager',
  bridgeCircuitBreaker: 'bridgeCircuitBreaker',
  tokenBridge: 'tokenBridge',
  adapterFailover: 'adapterFailover',
  accountingToken: 'accountingToken',
  queueManager: 'queueManager',
  shareManager: 'shareManager',
  slippageGuard: 'slippageGuard',
  shareTokenRegistrar: 'shareTokenRegistrar',
  subsidyManager: 'subsidyManager',
  oracleValuation: 'oracleValuation',
  batchRequestManager: 'batchRequestManager',
  syncManager: 'syncManager',
  freezeOnlyHook: 'transferHook',
  fullRestrictionsHook: 'transferHook',
  freelyTransferableHook: 'transferHook',
  redemptionRestrictionsHook: 'transferHook',
}

/**
 * The kind of the singleton the address book lists under `registryKey`, or `null` for a contract that takes no manager
 * call. A pool's on/off ramps, OnchainPM and Supervisor carry no registry key: `centrifuge.managerCallTargetKind`
 * resolves those.
 */
export function managerCallTargetKindOf(registryKey: string): ManagerCallTargetKind | null {
  return Object.hasOwn(SINGLETON_KINDS, registryKey) ? (SINGLETON_KINDS[registryKey] ?? null) : null
}

/**
 * The getters a pool's `Supervisor` exposes. The address book lists no ABI for it and no address: the factory deploys
 * one per pool, and the registry schema leaves `supervisorFactory` out.
 */
export const SUPERVISOR_ABI = parseAbi([
  'function hub() view returns (address)',
  'function poolId() view returns (uint64)',
  'function sentinelCount() view returns (uint256)',
])

type OnOffRampRow = { address: string }
type ProtocolContextLike = ObservedValueOf<ReturnType<Centrifuge['protocolContext']>>

/**
 * The kind of the contract `target` names on `centrifugeId` for a manager call of `poolId`: a singleton of any protocol
 * version deployed on the chain, a pool's on/off ramp, the pool's OnchainPM on the chain, or, on the hub chain, the pool's Supervisor (recognised by its
 * getters, since nothing lists its address). `null` when it is none of them.
 * @internal
 */
export async function resolveManagerCallTarget(
  root: Centrifuge,
  poolId: PoolId,
  centrifugeId: CentrifugeId,
  target: HexString
): Promise<ManagerCallTargetKind | null> {
  const { registry } = await root._addressBook()
  const contexts = await Promise.all(
    registry
      .versionsForChain(root.config.environment, centrifugeId)
      .map((protocolVersion) => firstValueFrom(root.protocolContext({ centrifugeId, protocolVersion })))
  )
  for (const context of contexts) {
    const addresses = context as unknown as Record<string, unknown>
    for (const [key, kind] of Object.entries(SINGLETON_KINDS)) {
      const address = addresses[key]
      if (typeof address === 'string' && isAddressEqual(address as HexString, target)) return kind
    }
  }

  const pool = await firstValueFrom(root.pool(poolId))
  const shareClasses = await firstValueFrom(pool.shareClasses())
  for (const shareClass of shareClasses) {
    const ramps = await firstValueFrom(
      root._queryData<OnOffRampRow[]>('onOffRampManagers', {
        tokenId: shareClass.id.toString(),
        centrifugeId: centrifugeId.toString(),
      })
    )
    if (ramps.some((ramp) => isAddressEqual(ramp.address as HexString, target))) return 'onOffRamp'
  }

  if (await isPoolOnchainPM(root, poolId, centrifugeId, target, contexts)) return 'onchainPM'

  if (centrifugeId === poolId.centrifugeId && (await isPoolSupervisor(root, poolId, target, contexts))) {
    return 'supervisor'
  }
  return null
}

/**
 * Whether `target` is the pool's OnchainPM on the chain: the address `OnchainPMFactory.getAddress(poolId)` gives, as
 * `PoolNetwork.onchainPM` finds it. The address is a CREATE2 prediction; a call to one not yet deployed is still a call
 * to the pool's OnchainPM.
 */
async function isPoolOnchainPM(
  root: Centrifuge,
  poolId: PoolId,
  centrifugeId: CentrifugeId,
  target: HexString,
  contexts: readonly ProtocolContextLike[]
): Promise<boolean> {
  const withFactory = contexts.filter((context) => context.onchainPMFactory)
  if (withFactory.length === 0) return false
  const client = await firstValueFrom(root.getClient(centrifugeId))
  const addresses = await Promise.all(
    withFactory.map((context) =>
      client
        .readContract({
          address: context.onchainPMFactory!,
          abi: context.contractAbis.OnchainPMFactory,
          functionName: 'getAddress',
          args: [poolId.raw],
        })
        .catch(() => undefined)
    )
  )
  return addresses.some((address) => typeof address === 'string' && isAddressEqual(address as HexString, target))
}

async function isPoolSupervisor(
  root: Centrifuge,
  poolId: PoolId,
  target: HexString,
  contexts: readonly { hub: HexString }[]
): Promise<boolean> {
  const client = await firstValueFrom(root.getClient(poolId.centrifugeId))
  try {
    const [hub, id] = await Promise.all([
      client.readContract({ address: target, abi: SUPERVISOR_ABI, functionName: 'hub' }),
      client.readContract({ address: target, abi: SUPERVISOR_ABI, functionName: 'poolId' }),
      client.readContract({ address: target, abi: SUPERVISOR_ABI, functionName: 'sentinelCount' }),
    ])
    return id === poolId.raw && contexts.some((context) => isAddressEqual(context.hub, hub))
  } catch {
    // Not a Supervisor: one of the getters is missing.
    return false
  }
}
