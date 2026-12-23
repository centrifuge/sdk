import { expect } from 'chai'
import { from, isObservable, lastValueFrom, of } from 'rxjs'
import sinon from 'sinon'
import { decodeAbiParameters, decodeFunctionData, zeroAddress } from 'viem'
import { ABIS_V3_3, resolveProtocolContext, UnsupportedForProtocolVersionError } from '@centrifuge/protocol'
import { Centrifuge } from '../Centrifuge.js'
import { stubChain, stubLayerZeroGlobalSet, stubMigrationRows } from '../tests/utils.js'
import type { HexString } from '../types/index.js'
import { BatchGasLimitExceededError } from '../utils/gas.js'
import { makeThenable } from '../utils/rx.js'
import { PoolId, ShareClassId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { PoolNetwork, type ShareClassDeployment } from './PoolNetwork.js'

const HUB = 1
const SPOKE = 2
const SPOKE_2 = 3
const POOL_ID = PoolId.from(HUB, 33)
const SC_ID = ShareClassId.from(POOL_ID, 1)
const SIGNER = '0x6bcb240d3e1f1c4321ecaffdacb45691dc03be5d' as HexString
const REQUEST_MANAGER = '0x19f46d8130e610c6c0f0116ea40fb781defade93' as HexString
const HOOK = '0x9999999999999999999999999999999999999999' as HexString
const MANAGER_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as HexString
const MANAGER_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as HexString
const GAS_SERVICE = '0xcccccccccccccccccccccccccccccccccccccccc' as HexString
const HASH = `0x${'11'.repeat(32)}` as HexString
const LZ_LIVE = { name: 'layerZero', isEnabled: true, crosschainInProgress: null }

const thenable = <T>(value: T) => makeThenable(of(value))
const registrar = (centrifugeId: number) =>
  resolveProtocolContext(POOL_ID.raw.toString(), '3.3', { environment: 'testnet', centrifugeId }).addresses
    .shareTokenRegistrar!

/**
 * A testnet SDK with pool 33 at `protocolVersion`, already active and wired on every network, with no share class active
 * there, so a deployment is one Hub batch. `activeShareClasses` lists the share classes already on the network.
 * With `maxBatchGasLimit` the fee is priced for real, each message needing 500k gas on the destination.
 */
function setup(
  options: { protocolVersion?: '3.2' | '3.3'; activeShareClasses?: ShareClassId[]; maxBatchGasLimit?: bigint } = {}
) {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  stubLayerZeroGlobalSet()
  const sent: HexString[] = []
  signWith(centrifuge, sent)
  sinon
    .stub(centrifuge as any, '_poolRows')
    .returns(
      of([{ id: POOL_ID.toString(), protocolVersion: options.protocolVersion ?? '3.3', migrationStatus: 'live' }])
    )
  stubMigrationRows(centrifuge)
  const reads: string[] = []
  stubChain(centrifuge, {
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.push(functionName)
      if (functionName === 'manager') return true
      if (functionName === 'requestManager') return REQUEST_MANAGER
      if (functionName === 'policy') return zeroAddress
      if (functionName === 'messageGas') return GAS_SERVICE
      if (functionName === 'messageOverallGasLimit') return 500_000n
      if (functionName === 'maxBatchGasLimit') return options.maxBatchGasLimit
      throw new Error(`unexpected read ${functionName}`)
    },
  })
  sinon.stub(centrifuge as any, '_queryDataOnce').callsFake((async (name: string) => {
    if (name !== 'poolAdapters') throw new Error(`unexpected data query "${name}"`)
    return [{ ...LZ_LIVE, adapter: { name: LZ_LIVE.name } }]
  }) as any)
  const estimate = options.maxBatchGasLimit
    ? sinon.spy(centrifuge, '_estimate')
    : sinon.stub(centrifuge, '_estimate').returns(thenable(0n) as any)
  sinon.stub(centrifuge, '_readMultiAdapter').callsFake((() => {
    const adapters = [
      resolveProtocolContext(POOL_ID.raw.toString(), '3.3', { environment: 'testnet' }).addresses.layerZeroAdapter!,
    ]
    return of({ adapters, threshold: 1 })
  }) as any)
  const pool = new Pool(centrifuge, POOL_ID)
  const active = (options.activeShareClasses ?? []).map((id) => ({ id }))
  sinon.stub(PoolNetwork.prototype, 'details').returns(thenable({ isActive: true, activeShareClasses: active }) as any)
  return { centrifuge, pool, network: new PoolNetwork(centrifuge, pool, SPOKE), sent, reads, estimate }
}

/** Signs every transaction the deploy sends, recording its calldata. */
function signWith(centrifuge: Centrifuge, sent: HexString[]) {
  const sendTransaction = async ({ data }: { data: HexString }) => {
    sent.push(data)
    return HASH
  }
  const walletClient = {
    uid: 'wallet',
    account: { address: SIGNER, type: 'json-rpc' },
    chain: { id: 11155111 },
    request: async () => {
      throw new Error('Method not found')
    },
    getChainId: async () => 11155111,
    sendTransaction,
  }
  const receipt = async ({ hash }: { hash: HexString }) => ({ status: 'success', transactionHash: hash, logs: [] })
  sinon.stub(centrifuge, '_transact').callsFake(((callback: any, centrifugeId: number) =>
    (async () => {
      const generator = callback({
        isBatching: false,
        signingAddress: SIGNER,
        centrifugeId,
        signal: new AbortController().signal,
        walletClient,
        publicClient: {
          getCode: async () => undefined,
          getTransactionReceipt: receipt,
          waitForTransactionReceipt: receipt,
        },
        root: centrifuge,
      })
      if (isObservable(generator)) {
        await lastValueFrom(generator, { defaultValue: undefined })
        return
      }
      for await (const _status of generator) void _status
    })()) as any)
}

type Call = { name: string; centrifugeId?: number; target?: HexString; manager?: HexString; canManage?: boolean }

/** The Hub batch as one entry per inner call, with a `managerCall`'s target and, for a hook grant, its manager. */
function hubBatch(data: HexString): Call[] {
  const outer = decodeFunctionData({ abi: ABIS_V3_3.Hub, data })
  const inner = outer.functionName === 'multicall' ? (outer.args![0] as readonly HexString[]) : [data]
  return inner.map((call) => {
    const decoded = decodeFunctionData({ abi: ABIS_V3_3.Hub, data: call })
    if (decoded.functionName !== 'managerCall') return { name: decoded.functionName }
    const [, centrifugeId, target, payload] = decoded.args as unknown as [bigint, number, HexString, HexString]
    const targetAddress = target.slice(0, 42) as HexString
    if (targetAddress !== HOOK) return { name: 'managerCall', centrifugeId, target: targetAddress }
    const [scId, kind, manager, canManage] = decodeAbiParameters(
      [{ type: 'bytes16' }, { type: 'uint8' }, { type: 'bytes32' }, { type: 'bool' }],
      payload
    )
    expect(scId).to.equal(SC_ID.raw)
    expect(kind).to.equal(0)
    return {
      name: 'managerCall',
      centrifugeId,
      target: targetAddress,
      manager: manager.slice(0, 42) as HexString,
      canManage,
    }
  })
}

const grant = (centrifugeId: number, manager: HexString): Call => ({
  name: 'managerCall',
  centrifugeId,
  target: HOOK,
  manager,
  canManage: true,
})
const setHook = (centrifugeId: number): Call => ({
  name: 'managerCall',
  centrifugeId,
  target: registrar(centrifugeId).toLowerCase() as HexString,
})

async function rejection(promise: PromiseLike<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected the deployment to be refused')
}

describe('PoolNetwork.deploy hookManagers (deployHookManagers)', () => {
  afterEach(() => sinon.restore())

  it('grants each hook manager after the token and its hook, in the same Hub batch', async () => {
    const { network, sent } = setup()

    await network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A, MANAGER_B] }])

    expect(sent).to.have.length(1)
    expect(hubBatch(sent[0]!)).to.deep.equal([
      { name: 'notifyShareClass' },
      setHook(SPOKE),
      grant(SPOKE, MANAGER_A),
      grant(SPOKE, MANAGER_B),
    ])
  })

  it('grants a manager given twice or in mixed case once, lower-cased', async () => {
    const { network, sent } = setup()
    const mixedCase = `0x${MANAGER_A.slice(2).toUpperCase()}` as HexString

    await network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [mixedCase, MANAGER_A] }])

    expect(hubBatch(sent[0]!)).to.deep.equal([{ name: 'notifyShareClass' }, setHook(SPOKE), grant(SPOKE, MANAGER_A)])
  })

  it('prices one ManagerCallFromHub message per grant', async () => {
    const { network, estimate } = setup()

    await network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A, MANAGER_B] }])

    const messages = estimate.firstCall.args[2] as unknown[]
    expect(messages).to.have.length(4)
  })

  it('builds the batch it built before when no hook managers are given', async () => {
    for (const deployment of [
      { id: SC_ID, hook: HOOK },
      { id: SC_ID, hook: HOOK, hookManagers: [] },
    ] satisfies ShareClassDeployment[]) {
      const { network, sent } = setup()
      await network.deployShareClasses([deployment])
      expect(hubBatch(sent[0]!)).to.deep.equal([{ name: 'notifyShareClass' }, setHook(SPOKE)])
      sinon.restore()
    }
  })

  it('grants per network when deployToNetworks deploys to several', async () => {
    const { centrifuge, pool, sent } = setup()
    // Every network is wired, so the deploys go out as one batch; each is signed here in turn to read its calls.
    sinon.stub(centrifuge, 'batchTransactions').callsFake(((_title: string, transactions: PromiseLike<unknown>[]) =>
      from(
        (async () => {
          for (const transaction of transactions) await transaction
          return { type: 'TransactionConfirmed' }
        })()
      )) as any)

    await pool.deployToNetworks([
      { centrifugeId: SPOKE, shareClasses: [{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A] }] },
      { centrifugeId: SPOKE_2, shareClasses: [{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_B] }] },
    ])

    const calls = sent.flatMap(hubBatch)
    expect(calls).to.deep.equal([
      { name: 'notifyShareClass' },
      setHook(SPOKE),
      grant(SPOKE, MANAGER_A),
      { name: 'notifyShareClass' },
      setHook(SPOKE_2),
      grant(SPOKE_2, MANAGER_B),
    ])
  })

  it('grants nothing to a share class already active on the network', async () => {
    const { network, sent } = setup({ activeShareClasses: [SC_ID] })

    const error = await rejection(network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A] }]))

    expect(error.message).to.equal('No share classes / vaults to deploy')
    expect(sent).to.have.length(0)
  })

  it('refuses hook managers on a v3.2 pool before reading the deployment state or signing', async () => {
    const { network, sent, reads } = setup({ protocolVersion: '3.2' })

    const error = await rejection(network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A] }]))

    expect(error).to.be.instanceOf(UnsupportedForProtocolVersionError)
    expect(sent).to.have.length(0)
    expect(reads).to.not.include('requestManager')
  })

  it('refuses hook managers for a share class deployed with no hook, before signing', async () => {
    const { network, sent } = setup()

    const error = await rejection(
      network.deployShareClasses([{ id: SC_ID, hook: zeroAddress, hookManagers: [MANAGER_A] }])
    )

    expect(error.message).to.contain('no hook')
    expect(sent).to.have.length(0)
  })

  it('refuses a batch over the destination maxBatchGasLimit before signing, naming the number of grants', async () => {
    const { network, sent } = setup({ maxBatchGasLimit: 1_000_000n })

    const error = await rejection(
      network.deployShareClasses([{ id: SC_ID, hook: HOOK, hookManagers: [MANAGER_A, MANAGER_B] }])
    )

    expect(error.message).to.contain('Batch gas 2000000 exceeds limit 1000000')
    expect(error.message).to.contain('2 hook manager grants')
    expect(error.cause).to.be.instanceOf(BatchGasLimitExceededError)
    expect(sent).to.have.length(0)
  })

  it('leaves the over-limit error as it is when the batch carries no grants', async () => {
    const { network } = setup({ maxBatchGasLimit: 500_000n })

    const error = await rejection(network.deployShareClasses([{ id: SC_ID, hook: HOOK }]))

    expect(error).to.be.instanceOf(BatchGasLimitExceededError)
    expect(error.message).to.equal(`Batch gas 1000000 exceeds limit 500000 for chain ${SPOKE}`)
  })
})
