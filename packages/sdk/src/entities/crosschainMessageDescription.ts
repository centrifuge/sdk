import type { HexString } from '../types/index.js'
import {
  amountOrRaw,
  asRecord,
  bigintOf,
  capitalizeFirstLetter,
  choice,
  contractLabel,
  describeRestriction,
  fieldLabel,
  formatDuration,
  formatPrice,
  isLongHex,
  line,
  managerKindLabel,
  parseMessageData,
  scalar,
  shortAddress,
  shortenHex,
  shortId,
  textField,
  unCamelCase,
  type CrosschainMessageField,
} from './crosschainFormat.js'
import type {
  CrosschainBlockchainRef,
  CrosschainInnerMessage,
  CrosschainPoolRef,
  CrosschainTokenRef,
} from './crosschainMessages.js'
import {
  describeManagerCall,
  managerCallFields,
  type ManagerCallDirection,
  type ManagerCallTargetKind,
} from './managerCallDescription.js'

export type { CrosschainMessageField } from './crosschainFormat.js'

/** A share token as the description context names it. */
export type CrosschainMessageTokenLabel = {
  name?: string
  symbol?: string
  decimals?: number
}

/**
 * Context used to enrich a cross-chain message description with human-readable labels. Every field is optional; a
 * label that cannot be resolved drops out of the line, or falls back to an ID.
 *
 * `pool`, `token` and `toBlockchain` mirror the joined references on a {@link CrosschainMessage}, so the typical call
 * site forwards them straight from the envelope:
 *
 * ```ts
 * describeCrosschainMessage(inner, {
 *   pool: message.pool,
 *   token: message.token,
 *   toBlockchain: message.toBlockchain,
 * })
 * ```
 */
export type CrosschainMessageDescriptionContext = {
  /** The pool; its first token labels a share message whose own token is not in the context. */
  pool?: Partial<CrosschainPoolRef> & { tokens?: CrosschainMessageTokenLabel[] }
  token?: Partial<CrosschainTokenRef>
  toBlockchain?: Partial<CrosschainBlockchainRef>
  /**
   * Decimals used to scale share amounts (transfers, issuance, revocation).
   * @defaultValue the decimals of the share class the message names in `shareClasses`, else the pool's first token's;
   * without any, a share amount reads as its raw integer marked `(raw)`
   */
  tokenDecimals?: number
  /**
   * Share classes by lowercase share class ID. A message or manager call that names one by `scId` takes its symbol and
   * decimals from here before `token` and `tokenDecimals`.
   */
  shareClasses?: Record<string, CrosschainMessageTokenLabel>
  /** Assets by decimal asset ID. An asset amount without its decimals here reads as its raw integer marked `(raw)`. */
  assets?: Record<string, { symbol?: string; decimals?: number }>
  /** Network names by centrifugeId, e.g. `{ 1: 'ethereum' }`. Without one a network reads `network <id>`. */
  networks?: Record<number, string>
  /** The pool currency, which a slippage limit is denominated in. */
  poolCurrency?: { symbol?: string; decimals?: number }
  /**
   * The kind of contract a `ManagerCallFromHub` or `ManagerCallFromSpoke` message targets, as
   * `centrifuge.managerCallTargetKind` resolves it. Without it the call reads `Manager call to 0x...`.
   */
  managerCallTarget?: ManagerCallTargetKind | null
  /**
   * Names for contract addresses, by lowercase address: a transfer hook (`freely transferable hook`), a valuation, a
   * NAV hook. A named contract reads as its name with its short address; any other as its short address alone.
   */
  contracts?: Record<string, string>
  /**
   * When the message was sent or the call scheduled, in unix seconds. A membership that ends within a day of it reads
   * as a removal; without it, an ending membership reads with its end date.
   */
  at?: number
}

/** Minimal shape needed to describe a message: its type and decoded `data`, an object or the indexer's JSON string. */
export type DescribableCrosschainMessage = Pick<CrosschainInnerMessage, 'messageType' | 'data'>

/**
 * Whether {@link describeCrosschainMessage} produces a fully resolved, user-facing description for a given message
 * type. A type not listed reads as its de-camel-cased name; callers may use this flag to hide or flag those rows.
 */
export const CROSSCHAIN_MESSAGE_DESCRIPTION_COMPLETE: Record<string, boolean> = {
  ScheduleUpgrade: true,
  CancelUpgrade: true,
  RegisterAsset: true,
  SetPoolAdapters: true,
  NotifyPool: true,
  NotifyShareClass: true,
  NotifyPricePoolPerShare: true,
  NotifyPricePoolPerAsset: true,
  NotifyShareMetadata: true,
  InitiateTransferShares: true,
  ExecuteTransferShares: true,
  UpdateRestriction: true,
  UpdateVault: true,
  UpdateAssets: true,
  UpdateShares: true,
  Request: true,
  RequestCallback: true,
  SetRequestManager: true,
  ManagerCallFromSpoke: true,
  ManagerCallFromHub: true,
  UpdateManager: true,
  SetPolicy: true,
  AuthorizeSpokeCall: true,
  UnauthorizeSpokeCall: true,
  // Retired in v3.3
  RecoverTokens: true,
  UpdateShareHook: true,
  UpdateContract: true,
  UpdateBalanceSheetManager: true,
  UpdateHoldingAmount: true,
  MaxAssetPriceAge: true,
  MaxSharePriceAge: true,
  // MessageLib v3.1 names, retired in v3.3
  UpdateGatewayManager: true,
  SetMaxAssetPriceAge: true,
  SetMaxSharePriceAge: true,
  TrustedContractUpdate: true,
  UntrustedContractUpdate: true,
}

/**
 * Returns `true` when a fully resolved description is available for `messageType`.
 * @see CROSSCHAIN_MESSAGE_DESCRIPTION_COMPLETE
 */
export function isCrosschainMessageDescriptionComplete(messageType: string): boolean {
  return CROSSCHAIN_MESSAGE_DESCRIPTION_COMPLETE[messageType] ?? false
}

/**
 * Investor-facing label for a `Request` / `RequestCallback` payload type, aligned with the app's order vocabulary:
 * - a deposit/redeem request reads as an investment/redemption,
 * - share issuance/revocation reads as the executed investment/redemption,
 * - a `Fulfilled…` callback reads as `Unlock …` (the funds/shares become claimable).
 *
 * Unmapped types fall back to a de-camel-cased label.
 */
const REQUEST_TYPE_LABELS: Record<string, string> = {
  IssuedShares: 'Executed investment',
  RevokedShares: 'Executed redemption',
}

function requestLabel(type: string): string {
  const mapped = REQUEST_TYPE_LABELS[type]
  if (mapped) return mapped
  const unlocked = type.startsWith('Fulfilled') ? `Unlock${type.slice('Fulfilled'.length)}` : type
  const vocab = unlocked.replace('DepositRequest', 'Investment').replace('RedeemRequest', 'Redemption')
  return unCamelCase(vocab)
}

/** The share class the message names by `scId`, when the context lists it. */
function shareClassOf(ctx: CrosschainMessageDescriptionContext, scId: unknown) {
  const id = scalar(scId)?.toLowerCase()
  return id ? ctx.shareClasses?.[id] : undefined
}

/** The share token label: the share class the message names, else the message's own token, else the pool's first. */
function tokenLabel(ctx: CrosschainMessageDescriptionContext, scId: unknown): string | undefined {
  const known = shareClassOf(ctx, scId)
  const first = ctx.pool?.tokens?.[0]
  return known?.name ?? known?.symbol ?? ctx.token?.name ?? ctx.token?.symbol ?? first?.name ?? first?.symbol
}

function tokenSymbol(ctx: CrosschainMessageDescriptionContext, scId: unknown): string | undefined {
  return shareClassOf(ctx, scId)?.symbol ?? ctx.token?.symbol ?? ctx.pool?.tokens?.[0]?.symbol
}

function shareDecimals(ctx: CrosschainMessageDescriptionContext, scId: unknown): number | undefined {
  return shareClassOf(ctx, scId)?.decimals ?? ctx.tokenDecimals ?? ctx.pool?.tokens?.[0]?.decimals
}

function knownAsset(ctx: CrosschainMessageDescriptionContext, assetId: unknown) {
  const id = bigintOf(assetId)
  return id === undefined ? undefined : ctx.assets?.[id.toString()]
}

/** The asset's symbol from the context, else its shortened ID. */
function assetLabel(ctx: CrosschainMessageDescriptionContext, assetId: unknown): string | undefined {
  const symbol = knownAsset(ctx, assetId)?.symbol
  if (symbol) return symbol
  const short = shortId(assetId)
  return short ? `asset ID ${short}` : undefined
}

/** `adapterList` is a uint16 count followed by one bytes32 per adapter, or the decoded list. */
function adapterCount(adapterList: unknown): number | undefined {
  if (Array.isArray(adapterList)) return adapterList.length
  if (typeof adapterList !== 'string' || !/^0x[0-9a-fA-F]{4}/.test(adapterList)) return undefined
  const count = parseInt(adapterList.slice(2, 6), 16)
  return adapterList.length === 6 + count * 64 ? count : undefined
}

/** 4-byte function selector of the spoke calldata an (un)authorize message carries. */
function callSelector(payload: unknown): string | undefined {
  return typeof payload === 'string' && /^0x[0-9a-fA-F]{8}/.test(payload) ? payload.slice(0, 10) : undefined
}

type DecodedPayload = { type?: string; data?: Record<string, unknown> }

function decodedPayloadOf(data: Record<string, unknown>): DecodedPayload | undefined {
  const value = data.decodedPayload
  return value && typeof value === 'object' ? (value as DecodedPayload) : undefined
}

function managerCallLine(
  data: Record<string, unknown>,
  context: CrosschainMessageDescriptionContext,
  direction: ManagerCallDirection
): string {
  const payload = scalar(data.payload)
  if (context.managerCallTarget && payload) {
    const described = describeManagerCall(context.managerCallTarget, payload as HexString, context, direction)
    if (described) return described
  }
  const target = shortAddress(data.target)
  const sender = direction === 'fromSpoke' ? shortAddress(data.sender) : undefined
  return line('Manager call', target && `to ${target}`, sender && `from ${sender}`)
}

/**
 * Turns a cross-chain message into a short, human-readable description, e.g. `"Update USDC price to 1.000000"` or
 * `"Deploy pool Anemoy"`.
 *
 * `data` is the decoded payload the indexer returns (`CrosschainInnerMessage.data`), as an object or as the JSON string
 * the indexer sends. Labels come from the optional {@link CrosschainMessageDescriptionContext}; a field that is missing
 * drops out of the line. A manager call is read with its target's encoding when the context names the target's kind
 * (`managerCallTarget`).
 */
export function describeCrosschainMessage(
  message: DescribableCrosschainMessage,
  context: CrosschainMessageDescriptionContext = {}
): string {
  const data = parseMessageData(message.data)
  const decimals = shareDecimals(context, data.scId)

  // Keyed off the indexer's decoded message name (e.g. 'NotifyPool'), which is distinct from the on-chain
  // `MessageType` enum used for encoding.
  switch (message.messageType) {
    case 'ScheduleUpgrade':
      return line('Schedule upgrade', shortAddress(data.target))

    case 'CancelUpgrade':
      return line('Cancel upgrade', shortAddress(data.target))

    case 'RegisterAsset': {
      const assetId = shortId(data.assetId)
      const base = line('Register asset', assetId && `ID ${assetId}`)
      const tokenId = bigintOf(data.tokenId)
      return tokenId ? `${base} (token ID ${tokenId})` : base
    }

    case 'SetPoolAdapters': {
      const count = adapterCount(data.adapterList)
      const threshold = scalar(data.threshold)
      const set = line('Set', count !== undefined && String(count), count === 1 ? 'pool adapter' : 'pool adapters')
      return threshold ? `${set}, ${threshold} of ${count ?? '?'} must confirm` : set
    }

    case 'NotifyPool':
      return line('Deploy pool', tokenLabel(context, data.scId))

    case 'NotifyShareClass':
      return line('Deploy share token', tokenSymbol(context, data.scId))

    case 'NotifyPricePoolPerShare': {
      const price = formatPrice(data.price)
      return line('Update', tokenSymbol(context, data.scId) ?? 'share', 'price', price && `to ${price}`)
    }

    case 'NotifyPricePoolPerAsset': {
      const price = formatPrice(data.price)
      return line('Update', knownAsset(context, data.assetId)?.symbol ?? 'asset', 'price', price && `to ${price}`)
    }

    case 'NotifyShareMetadata':
      return 'Update share metadata'

    case 'InitiateTransferShares':
    case 'ExecuteTransferShares': {
      const network = capitalizeFirstLetter(context.toBlockchain?.network)
      return line(
        message.messageType === 'InitiateTransferShares' ? 'Initiate transfer of' : 'Transfer',
        amountOrRaw(data.amount, decimals),
        tokenLabel(context, data.scId) ?? 'shares',
        network && `to ${network}`
      )
    }

    case 'UpdateRestriction': {
      const payload = decodedPayloadOf(data)
      const user = scalar(payload?.data?.user)
      const change =
        payload?.type === 'Member'
          ? ({ type: 'member', user, validUntil: bigintOf(payload.data?.validUntil) } as const)
          : payload?.type === 'Freeze'
            ? ({ type: 'freeze', user } as const)
            : payload?.type === 'Unfreeze'
              ? ({ type: 'unfreeze', user } as const)
              : ({ type: 'unknown' } as const)
      return describeRestriction(change, context.at).line
    }

    case 'UpdateVault': {
      const kind = bigintOf(data.kind)
      const verb = kind === 0n ? 'Deploy' : kind === 1n ? 'Link' : kind === 2n ? 'Unlink' : 'Update'
      return line(
        verb,
        tokenSymbol(context, data.scId),
        'vault',
        verb === 'Update' && kind !== undefined && `(kind ${kind})`
      )
    }

    // Sent by the spoke balance sheet; the amount is in the asset's decimals, which the message does not carry.
    case 'UpdateAssets':
    case 'UpdateHoldingAmount': {
      const asset = assetLabel(context, data.assetId) ?? 'asset'
      const amount = bigintOf(data.amount)
      if (amount === undefined) return `Update holding of ${asset}`
      if (amount === 0n) return `Sync holding of ${asset}`
      return line(
        choice(data.isIncrease, 'Increase', 'Decrease'),
        'holding of',
        asset,
        `by ${amountOrRaw(amount, knownAsset(context, data.assetId)?.decimals)}`
      )
    }

    case 'UpdateShares': {
      const symbol = tokenSymbol(context, data.scId)
      const shares = bigintOf(data.shares)
      if (shares === undefined) return line('Update', symbol, 'shares')
      if (shares === 0n) return line('Sync', symbol, 'shares')
      return line(choice(data.isIssuance, 'Issue', 'Revoke'), amountOrRaw(shares, decimals), symbol ?? 'shares')
    }

    case 'Request': {
      const payload = decodedPayloadOf(data)
      const investor = shortAddress(payload?.data?.investor)
      return line(payload?.type ? requestLabel(payload.type) : 'Request', investor && `by ${investor}`)
    }

    case 'RequestCallback': {
      const payload = decodedPayloadOf(data)
      return payload?.type ? requestLabel(payload.type) : 'Request callback'
    }

    case 'SetRequestManager': {
      const manager = shortAddress(data.manager)
      return manager ? `Set ${manager} as request manager` : 'Set request manager'
    }

    case 'ManagerCallFromHub':
      return managerCallLine(data, context, 'fromHub')

    case 'ManagerCallFromSpoke':
      return managerCallLine(data, context, 'fromSpoke')

    case 'UpdateManager': {
      const who = shortAddress(data.who)
      if (!who) return line('Update', managerKindLabel(data.kind))
      return line(choice(data.canManage, 'Add', 'Remove'), who, 'as', managerKindLabel(data.kind))
    }

    case 'SetPolicy': {
      const policy = shortAddress(data.policy)
      return policy ? `Set ${policy} as pool policy` : 'Set pool policy'
    }

    case 'AuthorizeSpokeCall':
      return line('Authorize spoke call', callSelector(data.payload))

    case 'UnauthorizeSpokeCall':
      return line('Unauthorize spoke call', callSelector(data.payload))

    // -- Retired in v3.3

    case 'RecoverTokens': {
      const target = shortAddress(data.target)
      return line('Recover tokens', target && `from ${target}`)
    }

    case 'UpdateShareHook': {
      const hook = contractLabel(context.contracts, data.hook)
      return line('Update share hook', hook && `to ${hook}`)
    }

    case 'UpdateContract': {
      const target = shortAddress(data.target)
      return line('Call', target && `to ${target}`)
    }

    case 'UpdateBalanceSheetManager': {
      const who = shortAddress(data.who)
      if (!who) return 'Update balance sheet manager'
      return line(choice(data.canManage, 'Add', 'Remove'), who, 'as balance sheet manager')
    }

    // -- MessageLib v3.1 names, retired in v3.3

    case 'UpdateGatewayManager': {
      const who = shortAddress(data.who)
      if (!who) return 'Update gateway manager'
      return line(choice(data.canManage, 'Add', 'Remove'), who, 'as gateway manager')
    }

    case 'MaxAssetPriceAge':
    case 'SetMaxAssetPriceAge': {
      const age = formatDuration(data.maxPriceAge)
      return line('Set max price age of', assetLabel(context, data.assetId) ?? 'asset', age && `to ${age}`)
    }

    case 'MaxSharePriceAge':
    case 'SetMaxSharePriceAge': {
      const age = formatDuration(data.maxPriceAge)
      return line('Set max price age of', tokenSymbol(context, data.scId) ?? 'share', age && `to ${age}`)
    }

    case 'TrustedContractUpdate': {
      const target = shortAddress(data.target)
      return line('Contract update', target && `to ${target}`)
    }

    case 'UntrustedContractUpdate': {
      const target = shortAddress(data.target)
      const sender = shortAddress(data.sender)
      return line('Untrusted contract update', target && `to ${target}`, sender && `from ${sender}`)
    }

    default:
      return unCamelCase(message.messageType) || message.messageType
  }
}

/** Fields read as an 18-decimal price, by message type. */
const PRICE_FIELDS: Record<string, string[]> = {
  NotifyPricePoolPerShare: ['price'],
  NotifyPricePoolPerAsset: ['price'],
}

/**
 * The decoded fields of an inner message for a detail view, one row each, in the order the indexer sends them. A
 * price reads as an 18-decimal number; any other amount is left in its smallest unit, since the message does not
 * carry its decimals. A long hex value is shortened with the whole value in `copyValue`, a nested payload (a request,
 * a restriction) is flattened into dotted keys (`decodedPayload.data.investor`), a list (an `adapterList`) is one row of
 * its values joined, and an empty value is left out. A manager call whose target kind the context
 * names (`managerCallTarget`) gets its decoded payload as `call.*` rows after its own fields.
 */
export function crosschainMessageFields(
  message: DescribableCrosschainMessage,
  context: CrosschainMessageDescriptionContext = {}
): CrosschainMessageField[] {
  const data = parseMessageData(message.data)
  const priceFields = new Set(PRICE_FIELDS[message.messageType] ?? [])
  const fields: CrosschainMessageField[] = []
  const add = (key: string, name: string, value: unknown, depth: number) => {
    if (value === null || value === undefined || value === '') return
    if (Array.isArray(value)) {
      // A decoded list, such as an `adapterList`: its short values joined, the whole list behind them.
      const items = value.map((item) => scalar(item)).filter((item): item is string => item !== undefined)
      if (items.length === 0) return
      const shown = items.map((item) => (isLongHex(item) ? shortenHex(item) : item)).join(', ')
      fields.push({ key, label: fieldLabel(name), value: shown, copyValue: items.join(', ') })
      return
    }
    if (typeof value === 'object') {
      // A request's `decodedPayload` nests its fields under `data`; nothing the indexer sends goes deeper.
      if (depth > 1) return
      for (const [nested, nestedValue] of Object.entries(asRecord(value))) {
        add(`${key}.${nested}`, nested, nestedValue, depth + 1)
      }
      return
    }
    if (depth === 0 && priceFields.has(name)) {
      const price = formatPrice(value)
      if (price !== undefined) {
        fields.push({ key, label: fieldLabel(name), value: price })
        return
      }
    }
    fields.push(textField(key, fieldLabel(name), String(value)))
  }
  for (const [key, value] of Object.entries(data)) add(key, key, value, 0)

  const direction: ManagerCallDirection | undefined =
    message.messageType === 'ManagerCallFromHub'
      ? 'fromHub'
      : message.messageType === 'ManagerCallFromSpoke'
        ? 'fromSpoke'
        : undefined
  const payload = scalar(data.payload)
  if (direction && context.managerCallTarget && payload) {
    fields.push(...managerCallFields(context.managerCallTarget, payload as HexString, context, direction))
  }
  return fields
}
