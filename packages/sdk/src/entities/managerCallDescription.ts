import { decodeAbiParameters, type AbiParameter } from 'viem'
import type { HexString } from '../types/index.js'
import type { CrosschainMessageDescriptionContext } from './crosschainMessageDescription.js'
import {
  amountOrRaw,
  booleanOf,
  limitOrRaw,
  bigintOf,
  capitalizeFirstLetter,
  choice,
  contractLabel,
  fieldLabel,
  formatAmount,
  formatDuration,
  formatPrice,
  fullAddress,
  line,
  scalar,
  shortAddress,
  shortenHex,
  shortId,
  textField,
  unCamelCase,
  type CrosschainMessageField,
} from './crosschainFormat.js'

/**
 * The kind of contract a `ManagerCallFromHub` or `ManagerCallFromSpoke` message targets. Its payload is ABI-encoded per
 * contract, so it can only be read once the target's kind is known: resolve it with
 * `centrifuge.managerCallTargetKind`, then pass it to {@link describeManagerCall} or as `managerCallTarget` in the
 * description context. `transferHook` covers every share token transfer hook (freeze only, full restrictions,
 * redemption restrictions, freely transferable).
 */
export type ManagerCallTargetKind =
  | 'navManager'
  | 'bridgeCircuitBreaker'
  | 'tokenBridge'
  | 'adapterFailover'
  | 'supervisor'
  | 'accountingToken'
  | 'onOffRamp'
  | 'queueManager'
  | 'shareManager'
  | 'slippageGuard'
  | 'shareTokenRegistrar'
  | 'transferHook'
  | 'subsidyManager'
  | 'oracleValuation'
  | 'batchRequestManager'
  | 'syncManager'
  | 'onchainPM'

/** `fromHub` for a `ManagerCallFromHub` message, `fromSpoke` for a `ManagerCallFromSpoke` one. */
export type ManagerCallDirection = 'fromHub' | 'fromSpoke'

/** A manager call payload read with its target's encoding. */
export type DecodedManagerCall = {
  kind: ManagerCallTargetKind
  direction: ManagerCallDirection
  /** The target's name for the call, such as `InitializeHolding` or `SetRateLimit`. */
  action: string
  /** The decoded arguments by name, the leading kind byte left out. Integers are bigints. */
  args: Record<string, unknown>
}

type CallShape = { action: string; params: readonly AbiParameter[] }

/**
 * How a target reads its payload: one fixed tuple, or a `uint8` kind at `kindAt` (the first or second word) that picks
 * the tuple. Each tuple is the full `abi.decode` of the target's `fromHub` or `fromSpoke`, kind included.
 */
type TargetShape = { single: CallShape } | { kindAt: 0 | 1; calls: Record<number, CallShape> }

const p = (name: string, type: string): AbiParameter => ({ name, type })
const KIND = p('kind', 'uint8')
const SC_ID = p('scId', 'bytes16')
const ASSET_ID = p('assetId', 'uint128')

/** `INAVManager.ManagerCall`, in enum order. `fromHub` reads every one; `fromSpoke` only the two initializations. */
const NAV_MANAGER_CALLS: Record<number, CallShape> = {
  0: { action: 'SetNavHook', params: [KIND, p('navHook', 'address')] },
  1: { action: 'InitializeNetwork', params: [KIND, p('centrifugeId', 'uint16')] },
  2: { action: 'InitializeHolding', params: [KIND, SC_ID, ASSET_ID] },
  3: { action: 'InitializeLiability', params: [KIND, SC_ID, ASSET_ID] },
  4: { action: 'UpdateHoldingValuation', params: [KIND, SC_ID, ASSET_ID, p('valuation', 'address')] },
  5: { action: 'CloseGainLoss', params: [KIND, p('centrifugeId', 'uint16')] },
  6: {
    action: 'UpdateManager',
    params: [KIND, p('centrifugeId', 'uint16'), p('who', 'bytes32'), p('canManage', 'bool')],
  },
  7: { action: 'SetDefaultValuation', params: [KIND, p('valuation', 'address')] },
  8: { action: 'SetAccountMetadata', params: [KIND, p('account', 'uint256'), p('metadata', 'bytes')] },
}

const TRANSFER_KEY = [
  KIND,
  SC_ID,
  p('originCentrifugeId', 'uint16'),
  p('targetCentrifugeId', 'uint16'),
  p('sender', 'bytes32'),
  p('receiver', 'bytes32'),
  p('amount', 'uint128'),
]

const FROM_HUB: Record<ManagerCallTargetKind, TargetShape> = {
  navManager: { kindAt: 0, calls: NAV_MANAGER_CALLS },
  // `IBridgeCircuitBreaker.ConfigKind`
  bridgeCircuitBreaker: {
    kindAt: 0,
    calls: {
      0: { action: 'SetPaused', params: [KIND, SC_ID, p('isPaused', 'bool')] },
      1: {
        action: 'SetRateLimit',
        params: [KIND, SC_ID, p('centrifugeId', 'uint16'), p('max', 'uint128'), p('windowSeconds', 'uint32')],
      },
      2: { action: 'AuthorizeTransfer', params: TRANSFER_KEY },
      3: { action: 'CancelTransferAuthorizations', params: TRANSFER_KEY },
    },
  },
  tokenBridge: {
    single: {
      action: 'UpdateGasLimits',
      params: [SC_ID, p('extraGasLimit', 'uint128'), p('remoteExtraGasLimit', 'uint128')],
    },
  },
  // `IAdapterFailover.HubCall`
  adapterFailover: {
    kindAt: 0,
    calls: {
      0: { action: 'CancelFailover', params: [KIND, p('centrifugeId', 'uint16')] },
      1: { action: 'UpdateSteward', params: [KIND, p('who', 'address'), p('isSteward', 'bool')] },
    },
  },
  // `ISupervisor.TrustedCall`
  supervisor: {
    kindAt: 0,
    calls: {
      0: { action: 'AddSentinel', params: [KIND, p('sentinel', 'address')] },
      1: { action: 'RemoveSentinel', params: [KIND, p('sentinel', 'address')] },
    },
  },
  accountingToken: { single: { action: 'UpdateMinter', params: [p('who', 'bytes32'), p('canMint', 'bool')] } },
  // `IOnOffRamp.TrustedCall`
  onOffRamp: {
    kindAt: 0,
    calls: {
      0: { action: 'Onramp', params: [KIND, ASSET_ID, p('isEnabled', 'bool')] },
      1: { action: 'Relayer', params: [KIND, p('relayer', 'bytes32'), p('isEnabled', 'bool')] },
      2: { action: 'Offramp', params: [KIND, ASSET_ID, p('receiver', 'bytes32'), p('isEnabled', 'bool')] },
      3: { action: 'Withdraw', params: [KIND, ASSET_ID, p('amount', 'uint128'), p('receiver', 'bytes32')] },
    },
  },
  queueManager: {
    single: {
      action: 'UpdateQueueConfig',
      params: [SC_ID, p('minDelay', 'uint64'), p('extraGasLimit', 'uint64')],
    },
  },
  // `IShareManager.ManagerCall`
  shareManager: {
    kindAt: 0,
    calls: {
      0: { action: 'Issue', params: [KIND, SC_ID, p('account', 'bytes32'), p('shares', 'uint128')] },
      1: { action: 'Revoke', params: [KIND, SC_ID, p('account', 'bytes32'), p('shares', 'uint128')] },
    },
  },
  slippageGuard: {
    single: { action: 'SetConfig', params: [SC_ID, p('maxPeriodLoss', 'uint128'), p('periodDuration', 'uint32')] },
  },
  // `IShareTokenRegistrar.RegistrarCall`
  shareTokenRegistrar: {
    kindAt: 0,
    calls: {
      0: { action: 'SetHook', params: [KIND, SC_ID, p('hook', 'address')] },
      1: { action: 'SetVault', params: [KIND, SC_ID, ASSET_ID, p('vault', 'address')] },
      2: { action: 'UpdateWard', params: [KIND, SC_ID, p('ward', 'address'), p('authorized', 'bool')] },
    },
  },
  // `IBaseTransferHook.TrustedCall`, the kind after the share class
  transferHook: {
    kindAt: 1,
    calls: {
      0: { action: 'UpdateHookManager', params: [SC_ID, KIND, p('manager', 'bytes32'), p('canManage', 'bool')] },
    },
  },
  subsidyManager: { single: { action: 'Withdraw', params: [p('who', 'bytes32'), p('value', 'uint256')] } },
  oracleValuation: {
    single: {
      action: 'UpdateFeeder',
      params: [p('centrifugeId', 'uint16'), p('feeder', 'bytes32'), p('canFeed', 'bool')],
    },
  },
  // `ManagerAction` of the BatchRequestManager; 0 is `Invalid`
  batchRequestManager: {
    kindAt: 0,
    calls: {
      1: {
        action: 'ApproveDeposits',
        params: [
          KIND,
          SC_ID,
          ASSET_ID,
          p('epoch', 'uint32'),
          p('approvedAssetAmount', 'uint128'),
          p('price', 'uint128'),
          p('refund', 'address'),
        ],
      },
      2: {
        action: 'ApproveRedeems',
        params: [
          KIND,
          SC_ID,
          ASSET_ID,
          p('epoch', 'uint32'),
          p('approvedShareAmount', 'uint128'),
          p('price', 'uint128'),
        ],
      },
      3: {
        action: 'IssueShares',
        params: [
          KIND,
          SC_ID,
          ASSET_ID,
          p('epoch', 'uint32'),
          p('price', 'uint128'),
          p('extraGasLimit', 'uint128'),
          p('refund', 'address'),
        ],
      },
      4: {
        action: 'RevokeShares',
        params: [
          KIND,
          SC_ID,
          ASSET_ID,
          p('epoch', 'uint32'),
          p('price', 'uint128'),
          p('extraGasLimit', 'uint128'),
          p('refund', 'address'),
        ],
      },
      5: {
        action: 'ForceCancelDepositRequest',
        params: [KIND, SC_ID, p('investor', 'bytes32'), ASSET_ID, p('refund', 'address')],
      },
      6: {
        action: 'ForceCancelRedeemRequest',
        params: [KIND, SC_ID, p('investor', 'bytes32'), ASSET_ID, p('refund', 'address')],
      },
    },
  },
  // `IVaultManagers.TrustedCall` of the SyncManager, the kind after the share class
  syncManager: {
    kindAt: 1,
    calls: {
      0: { action: 'Valuation', params: [SC_ID, KIND, p('valuation', 'bytes32')] },
      1: { action: 'MaxReserve', params: [SC_ID, KIND, ASSET_ID, p('maxReserve', 'uint128')] },
    },
  },
  // `OnchainPM.fromHub`: the strategist (an address, right-padded) and the Merkle root of the scripts it may run
  onchainPM: { single: { action: 'UpdatePolicy', params: [p('strategist', 'bytes32'), p('root', 'bytes32')] } },
}

/** Targets reached by `ManagerCallFromSpoke`, which validate the spoke-side sender themselves. */
const FROM_SPOKE: Partial<Record<ManagerCallTargetKind, TargetShape>> = {
  navManager: { kindAt: 0, calls: { 2: NAV_MANAGER_CALLS[2]!, 3: NAV_MANAGER_CALLS[3]! } },
  oracleValuation: {
    single: {
      action: 'UpdatePrice',
      params: [SC_ID, ASSET_ID, p('price', 'uint128'), p('priceAt', 'uint64')],
    },
  },
}

/**
 * Reads a manager call payload with the encoding of its target. Returns `null` when the target takes no call in that
 * direction, the kind byte names no call, or the payload does not decode.
 */
export function decodeManagerCall(
  kind: ManagerCallTargetKind,
  payload: HexString,
  direction: ManagerCallDirection = 'fromHub'
): DecodedManagerCall | null {
  const shape = (direction === 'fromHub' ? FROM_HUB : FROM_SPOKE)[kind]
  if (!shape || !/^0x[0-9a-fA-F]*$/.test(payload)) return null
  try {
    let call: CallShape | undefined
    if ('single' in shape) {
      call = shape.single
    } else {
      const prefix = shape.kindAt === 0 ? [KIND] : [SC_ID, KIND]
      const decoded = decodeAbiParameters(prefix, payload)
      call = shape.calls[Number(decoded[shape.kindAt])]
    }
    if (!call) return null
    const values = decodeAbiParameters(call.params, payload)
    const args: Record<string, unknown> = {}
    call.params.forEach((param, i) => {
      if (param.name !== 'kind') args[param.name!] = values[i]
    })
    return { kind, direction, action: call.action, args }
  } catch {
    return null
  }
}

/** The names a description can put in place of IDs, from the context. */
function namesOf(context: CrosschainMessageDescriptionContext) {
  const shareClass = (scId: unknown) => {
    const id = scalar(scId)?.toLowerCase()
    return id ? context.shareClasses?.[id] : undefined
  }
  const asset = (assetId: unknown) => {
    const id = bigintOf(assetId)
    return id === undefined ? undefined : context.assets?.[id.toString()]
  }
  const network = (centrifugeId: unknown) => {
    const id = bigintOf(centrifugeId)
    if (id === undefined) return undefined
    return capitalizeFirstLetter(context.networks?.[Number(id)]) ?? `network ${id}`
  }
  return {
    share: (scId: unknown) => {
      const known = shareClass(scId)
      const symbol = known?.symbol ?? known?.name ?? context.token?.symbol ?? context.token?.name
      if (symbol) return symbol
      const id = scalar(scId)
      return id ? `share class ${shortenHex(id)}` : 'shares'
    },
    /** Raw, marked so, when no share decimals are known: never scaled by a guess. */
    shareAmount: (raw: unknown, scId: unknown) =>
      amountOrRaw(raw, shareClass(scId)?.decimals ?? context.tokenDecimals ?? context.pool?.tokens?.[0]?.decimals),
    asset: (assetId: unknown) => {
      const known = asset(assetId)
      if (known?.symbol) return known.symbol
      const id = shortId(bigintOf(assetId)?.toString())
      return id ? `asset ID ${id}` : 'asset'
    },
    /** Raw, marked so, when the asset's decimals are not in the context: the payload does not carry them. */
    assetAmount: (raw: unknown, assetId: unknown) => amountOrRaw(raw, asset(assetId)?.decimals),
    assetLimit: (raw: unknown, assetId: unknown) => limitOrRaw(raw, asset(assetId)?.decimals),
    shareLimit: (raw: unknown, scId: unknown) =>
      limitOrRaw(raw, shareClass(scId)?.decimals ?? context.tokenDecimals ?? context.pool?.tokens?.[0]?.decimals),
    /** The network an asset ID was registered on, its upper 16 bits. */
    assetNetwork: (assetId: unknown) => {
      const id = bigintOf(assetId)
      return id === undefined ? undefined : network(id >> 112n)
    },
    network,
    poolAmount: (raw: unknown) => {
      const decimals = context.poolCurrency?.decimals
      return line(amountOrRaw(raw, decimals), decimals !== undefined && context.poolCurrency?.symbol)
    },
    contract: (address: unknown) => contractLabel(context.contracts, address),
  }
}

const enable = choice

/**
 * One line for a manager call, e.g. `"Initialize JTRSY holding of USDC on Base"` or `"Add 0xabc...123 as sentinel"`.
 * Share class, asset and network names come from the context, else their IDs; an amount whose decimals the context
 * does not give reads as its raw integer marked `(raw)`. Returns `undefined` when the payload does not decode for `kind`.
 */
export function describeManagerCall(
  kind: ManagerCallTargetKind,
  payload: HexString,
  context: CrosschainMessageDescriptionContext = {},
  direction: ManagerCallDirection = 'fromHub'
): string | undefined {
  const call = decodeManagerCall(kind, payload, direction)
  if (!call) return undefined
  const a = call.args
  const n = namesOf(context)
  const addOrRemove = (on: unknown) => enable(on, 'Add', 'Remove')

  switch (`${kind}.${call.action}`) {
    case 'navManager.SetNavHook':
      return line('Set NAV hook to', n.contract(a.navHook))
    case 'navManager.InitializeNetwork':
      return line('Initialize NAV of', n.network(a.centrifugeId))
    case 'navManager.InitializeHolding':
      return line('Initialize', n.share(a.scId), 'holding of', n.asset(a.assetId), 'on', n.assetNetwork(a.assetId))
    case 'navManager.InitializeLiability':
      return line('Initialize', n.share(a.scId), 'liability of', n.asset(a.assetId), 'on', n.assetNetwork(a.assetId))
    case 'navManager.UpdateHoldingValuation':
      return line('Set valuation of', n.share(a.scId), 'holding of', n.asset(a.assetId), 'to', n.contract(a.valuation))
    case 'navManager.CloseGainLoss':
      return line('Close gain and loss of', n.network(a.centrifugeId))
    case 'navManager.UpdateManager':
      return line(addOrRemove(a.canManage), shortAddress(a.who), 'as NAV manager on', n.network(a.centrifugeId))
    case 'navManager.SetDefaultValuation':
      return line('Set default valuation to', n.contract(a.valuation))
    case 'navManager.SetAccountMetadata':
      return line('Set metadata of account', scalar(a.account))

    case 'bridgeCircuitBreaker.SetPaused':
      return line(enable(a.isPaused, 'Pause', 'Unpause'), 'share transfers of', n.share(a.scId))
    case 'bridgeCircuitBreaker.SetRateLimit': {
      // The limit is per origin chain: transfers of the share class arriving from `centrifugeId`.
      const max = n.shareLimit(a.max, a.scId)
      const window = formatDuration(a.windowSeconds)
      return `${line('Set rate limit of', n.share(a.scId), 'from', n.network(a.centrifugeId))}: ${line(
        max,
        'per',
        window
      )}`
    }
    case 'bridgeCircuitBreaker.AuthorizeTransfer':
    case 'bridgeCircuitBreaker.CancelTransferAuthorizations':
      return line(
        call.action === 'AuthorizeTransfer' ? 'Authorize transfer of' : 'Cancel transfer authorizations of',
        n.shareAmount(a.amount, a.scId),
        n.share(a.scId),
        'from',
        shortAddress(a.sender),
        'on',
        n.network(a.originCentrifugeId),
        'to',
        shortAddress(a.receiver),
        'on',
        n.network(a.targetCentrifugeId)
      )

    case 'tokenBridge.UpdateGasLimits':
      return line(
        'Set bridge gas of',
        n.share(a.scId),
        `to ${scalar(a.extraGasLimit)} here and ${scalar(a.remoteExtraGasLimit)} on the remote chain`
      )

    case 'adapterFailover.CancelFailover':
      return line('Cancel adapter failover on', n.network(a.centrifugeId))
    case 'adapterFailover.UpdateSteward':
      return line(addOrRemove(a.isSteward), shortAddress(a.who), 'as adapter steward')

    case 'supervisor.AddSentinel':
      return line('Add', shortAddress(a.sentinel), 'as sentinel')
    case 'supervisor.RemoveSentinel':
      return line('Remove', shortAddress(a.sentinel), 'as sentinel')

    case 'accountingToken.UpdateMinter':
      return line(addOrRemove(a.canMint), shortAddress(a.who), 'as accounting token minter')

    case 'onOffRamp.Onramp':
      return line(enable(a.isEnabled, 'Enable', 'Disable'), 'onramp of', n.asset(a.assetId))
    case 'onOffRamp.Relayer':
      return line(addOrRemove(a.isEnabled), shortAddress(a.relayer), 'as ramp relayer')
    case 'onOffRamp.Offramp':
      return line(
        enable(a.isEnabled, 'Enable', 'Disable'),
        'offramp of',
        n.asset(a.assetId),
        'to',
        shortAddress(a.receiver)
      )
    case 'onOffRamp.Withdraw':
      return line('Withdraw', n.assetAmount(a.amount, a.assetId), n.asset(a.assetId), 'to', shortAddress(a.receiver))

    case 'queueManager.UpdateQueueConfig':
      return line('Set queue of', n.share(a.scId), 'to a minimum delay of', formatDuration(a.minDelay))

    case 'shareManager.Issue':
      return line('Issue', n.shareAmount(a.shares, a.scId), n.share(a.scId), 'to', shortAddress(a.account))
    case 'shareManager.Revoke':
      return line('Revoke', n.shareAmount(a.shares, a.scId), n.share(a.scId), 'from', shortAddress(a.account))

    case 'slippageGuard.SetConfig': {
      const loss = n.poolAmount(a.maxPeriodLoss)
      if (bigintOf(a.maxPeriodLoss) === 0n) return line('Disable slippage limit of', n.share(a.scId))
      return `${line('Set slippage limit of', n.share(a.scId))}: ${line(
        loss ? `${loss} loss` : 'max loss',
        'per',
        formatDuration(a.periodDuration)
      )}`
    }

    case 'shareTokenRegistrar.SetHook':
      return line('Set transfer hook of', n.share(a.scId), 'to', n.contract(a.hook))
    case 'shareTokenRegistrar.SetVault':
      return bigintOf(a.vault) === 0n
        ? line('Clear', n.share(a.scId), 'vault for', n.asset(a.assetId))
        : line('Set', n.share(a.scId), 'vault for', n.asset(a.assetId), 'to', shortAddress(a.vault))
    case 'shareTokenRegistrar.UpdateWard': {
      // A ward can do anything to the token: mint, burn, change its hook, add more wards.
      const authorized = booleanOf(a.authorized)
      if (authorized === undefined) {
        return line('Grant or revoke (unknown) full control (ward) of', n.share(a.scId), 'for', shortAddress(a.ward))
      }
      return line(
        authorized ? 'Grant' : 'Revoke',
        'full control (ward) of',
        n.share(a.scId),
        authorized ? 'to' : 'from',
        shortAddress(a.ward)
      )
    }

    case 'transferHook.UpdateHookManager':
      return line(addOrRemove(a.canManage), shortAddress(a.manager), 'as hook manager of', n.share(a.scId))

    case 'subsidyManager.Withdraw':
      return line('Withdraw', formatAmount(a.value, 18), 'subsidy to', shortAddress(a.who))

    case 'oracleValuation.UpdateFeeder':
      return line(addOrRemove(a.canFeed), shortAddress(a.feeder), 'as price feeder on', n.network(a.centrifugeId))
    case 'oracleValuation.UpdatePrice':
      return line('Update', n.asset(a.assetId), 'price of', n.share(a.scId), 'to', formatPrice(a.price))

    case 'batchRequestManager.ApproveDeposits':
      return line(
        'Approve',
        n.assetAmount(a.approvedAssetAmount, a.assetId),
        n.asset(a.assetId),
        'deposits of',
        n.share(a.scId),
        `(epoch ${scalar(a.epoch)})`
      )
    case 'batchRequestManager.ApproveRedeems':
      return line(
        'Approve',
        n.shareAmount(a.approvedShareAmount, a.scId),
        n.share(a.scId),
        'redemptions for',
        n.asset(a.assetId),
        `(epoch ${scalar(a.epoch)})`
      )
    case 'batchRequestManager.IssueShares':
    case 'batchRequestManager.RevokeShares':
      return line(
        call.action === 'IssueShares' ? 'Issue' : 'Revoke',
        n.share(a.scId),
        'for',
        n.asset(a.assetId),
        'at',
        formatPrice(a.price),
        `(epoch ${scalar(a.epoch)})`
      )
    case 'batchRequestManager.ForceCancelDepositRequest':
      return line('Force cancel investment of', shortAddress(a.investor), 'in', n.share(a.scId))
    case 'batchRequestManager.ForceCancelRedeemRequest':
      return line('Force cancel redemption of', shortAddress(a.investor), 'in', n.share(a.scId))

    case 'syncManager.Valuation':
      return line('Set valuation of', n.share(a.scId), 'deposits to', n.contract(a.valuation))
    case 'syncManager.MaxReserve':
      return line(
        'Set max reserve of',
        n.share(a.scId),
        'for',
        n.asset(a.assetId),
        'to',
        n.assetLimit(a.maxReserve, a.assetId) ?? 'unknown'
      )

    case 'onchainPM.UpdatePolicy':
      return bigintOf(a.root) === 0n
        ? line('Clear policy root of', shortAddress(a.strategist))
        : line('Set policy root of', shortAddress(a.strategist), 'to', shortenHex(String(a.root)))

    default:
      return undefined
  }
}

const PRICE_ARGS = new Set(['price'])
const ADDRESS_ARGS = new Set([
  'navHook',
  'valuation',
  'who',
  'sentinel',
  'relayer',
  'receiver',
  'account',
  'hook',
  'vault',
  'ward',
  'manager',
  'feeder',
  'investor',
  'refund',
  'sender',
  'strategist',
])

/** Asset amounts, in the decimals of the call's `assetId` where the context gives them. */
const ASSET_AMOUNT_ARGS = new Set(['approvedAssetAmount', 'maxReserve'])

/**
 * The decoded arguments of a manager call as fields for a detail view, the call's name first. A price reads as an
 * 18-decimal number, a share amount in the context's share decimals, an address in full behind its short form, and a
 * network or asset by name where the context gives one. Empty when the payload does not decode for `kind`.
 */
export function managerCallFields(
  kind: ManagerCallTargetKind,
  payload: HexString,
  context: CrosschainMessageDescriptionContext = {},
  direction: ManagerCallDirection = 'fromHub'
): CrosschainMessageField[] {
  const call = decodeManagerCall(kind, payload, direction)
  if (!call) return []
  const n = namesOf(context)
  const fields: CrosschainMessageField[] = [{ key: 'call.action', label: 'Call', value: unCamelCase(call.action) }]
  for (const [name, value] of Object.entries(call.args)) {
    const key = `call.${name}`
    const label = fieldLabel(name)
    if (value === undefined || value === null || value === '' || value === '0x') continue
    if (PRICE_ARGS.has(name)) {
      fields.push({ key, label, value: formatPrice(value) ?? String(value) })
    } else if (
      name === 'shares' ||
      name === 'approvedShareAmount' ||
      name === 'max' ||
      (name === 'amount' && kind === 'bridgeCircuitBreaker')
    ) {
      fields.push({ key, label, value: n.shareAmount(value, call.args.scId) ?? String(value) })
    } else if (ASSET_AMOUNT_ARGS.has(name) || (name === 'amount' && kind === 'onOffRamp')) {
      fields.push({ key, label, value: n.assetAmount(value, call.args.assetId) ?? String(value) })
    } else if (name === 'value' && kind === 'subsidyManager') {
      fields.push({ key, label, value: formatAmount(value, 18) ?? String(value) })
    } else if (name === 'account' && kind === 'navManager') {
      // `SetAccountMetadata` names a ledger account by its uint256 ID, not an address.
      fields.push(textField(key, label, String(value)))
    } else if (/centrifugeId$/i.test(name)) {
      fields.push({ key, label: name === 'centrifugeId' ? 'Network' : label, value: n.network(value) ?? String(value) })
    } else if (name === 'assetId') {
      fields.push({ key, label, value: n.asset(value), copyValue: String(value) })
    } else if (ADDRESS_ARGS.has(name)) {
      const address = fullAddress(value)
      fields.push(address ? textField(key, label, address) : textField(key, label, String(value)))
    } else if (/seconds$|delay$|duration$|age$/i.test(name)) {
      fields.push({ key, label, value: formatDuration(value) ?? String(value) })
    } else {
      fields.push(textField(key, label, String(value)))
    }
  }
  return fields
}
