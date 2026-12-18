import type { PoolSummaryOrders, PoolSummaryRow, PoolSummaryTokenRow } from '@centrifuge/queries/core'
import { Balance, Price } from '../utils/BigInt.js'
import { NATIONAL_CURRENCY_METADATA } from '../utils/currencies.js'
import type { HexString } from '../types/index.js'
import { AssetId, CentrifugeId, ShareClassId } from '../utils/types.js'
import type { Pool } from './Pool.js'
import type { ShareClass } from './ShareClass.js'

/**
 * What `centrifuge.pools({ include })` reads beside each pool. `orderTotals` needs `details`, since the totals are in
 * the pool currency the details carry.
 */
export type PoolsInclude = { details?: boolean; orderTotals?: false } | { details: true; orderTotals?: boolean }

/**
 * Which pools `centrifuge.pools({ filter })` keeps. `hubManager`: the pools the address, in any case, is a hub manager
 * of, from one indexer read of its manager rows. A display filter, like `pool.isPoolManager`, never an authorization
 * check.
 */
export type PoolsFilter = { hubManager?: HexString }

/** The pool currency as the indexer knows it; national currencies have 18 decimals. */
export type PoolSummaryCurrency = { name: string; symbol: string; decimals: number }

/** A share class as the indexer knows it. */
export type ShareClassSummary = {
  shareClass: ShareClass
  id: ShareClassId
  name: string
  symbol: string
  /** The hub's last committed price per share; null before the first. */
  pricePerShare: Price | null
  priceComputedAt: Date | null
  /** The share tokens issued on every network, in the pool's decimals. */
  totalIssuance: Balance
  /** `totalIssuance` at `pricePerShare`; null without a price. */
  nav: Balance | null
  hubCentrifugeId: CentrifugeId
  /** The networks the share token is deployed on. */
  deployedCentrifugeIds: CentrifugeId[]
}

/** A pool's currency and share classes, read from the indexer. Pool metadata (name, icon) is `pool.metadata()`. */
export type PoolSummaryDetails = {
  /** Null when the indexer cannot name the currency. */
  currency: PoolSummaryCurrency | null
  shareClasses: ShareClassSummary[]
}

/**
 * A share class's outstanding orders over its linked vaults, in the pool currency's decimals, totalled as
 * `shareClass.pendingAmounts()` totals them except that deposits are priced at the asset price the indexer holds on the
 * escrow, and the queued totals have no counterpart there. Redemptions are share amounts scaled to the currency's
 * decimals, not priced.
 */
export type ShareClassOrderTotals = {
  pendingInvestments: Balance
  queuedInvestments: Balance
  approvedInvestments: Balance
  pendingRedemptions: Balance
  queuedRedemptions: Balance
  approvedRedemptions: Balance
}

/**
 * The order totals of one share class. `totals` is null when an asset with deposits has no price, where
 * `pendingAmounts()` prices it at 1; an asset the hub holds no holding for is priced at 1 in both.
 */
export type ShareClassOrderTotalsEntry = { shareClassId: ShareClassId; totals: ShareClassOrderTotals | null }

/** The flag `K` of an include, `undefined` when absent. */
export type PoolsIncludeFlag<I, K extends string> = [I] extends [{ [P in K]?: infer V }]
  ? unknown extends V
    ? undefined
    : V
  : undefined

/** A field present for a literal `true`, absent for `false` or no flag, and optional for a `boolean`. */
export type PoolsIncludedField<V, K extends string, T> = [V] extends [true]
  ? { [P in K]: T }
  : [V] extends [false | undefined]
    ? Record<never, never>
    : { [P in K]?: T }

/** One entry of `centrifuge.pools({ include })`: the fields follow the flags asked. */
export type PoolWithInclude<I extends PoolsInclude> = { pool: Pool } & PoolsIncludedField<
  PoolsIncludeFlag<I, 'details'>,
  'details',
  PoolSummaryDetails
> &
  PoolsIncludedField<PoolsIncludeFlag<I, 'orderTotals'>, 'orderTotals', ShareClassOrderTotalsEntry[]>

/**
 * The currency as `Pool.currency()` gives it for the same id: a placeholder for an unset one, the national currency's
 * own name for an ISO 4217 number.
 * @internal
 */
export function poolSummaryCurrency(row: PoolSummaryRow): PoolSummaryCurrency | null {
  if (row.currency === null || row.currency === '0') return { name: 'Unknown', symbol: '???', decimals: 18 }
  const assetId = new AssetId(row.currency)
  const code = assetId.nationalCurrencyCode
  if (code) {
    const national = NATIONAL_CURRENCY_METADATA[code]
    return national ? { name: national.name, symbol: national.symbol, decimals: 18 } : null
  }
  const asset = row.currencyAsset
  if (!asset || asset.decimals === null) return null
  return { name: asset.name ?? '', symbol: asset.symbol ?? '', decimals: asset.decimals }
}

/**
 * A share class's details as `ShareClass.details()` computes them, from the indexer: the issuance summed over the
 * networks in the pool's decimals.
 * @internal
 */
export function shareClassSummary(
  token: PoolSummaryTokenRow,
  poolDecimals: number,
  hubCentrifugeId: CentrifugeId
): Omit<ShareClassSummary, 'shareClass'> {
  const totalIssuance = token.instances.reduce(
    (acc, instance) => acc.add(new Balance(instance.totalIssuance ?? '0', poolDecimals)),
    new Balance(0n, poolDecimals)
  )
  const pricePerShare = token.tokenPrice === null ? null : new Price(token.tokenPrice)
  return {
    id: new ShareClassId(token.id),
    name: token.name ?? '',
    symbol: token.symbol ?? '',
    pricePerShare,
    priceComputedAt: token.tokenPriceComputedAt ? new Date(token.tokenPriceComputedAt) : null,
    totalIssuance,
    nav: pricePerShare ? totalIssuance.mul(pricePerShare) : null,
    hubCentrifugeId,
    deployedCentrifugeIds: token.instances.map((instance) => Number(instance.centrifugeId) as CentrifugeId),
  }
}

const versionRank = (version: string | null) => (version ?? '').split('.').map(Number)

function newerVersionFirst(a: string | null, b: string | null) {
  const [x, y] = [versionRank(a), versionRank(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (y[i] ?? 0) - (x[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * The price `balances()` gives an asset: 1 while the hub holds no holding for it, otherwise the price on the escrow of
 * the newest protocol version. A legacy escrow keeps the last price of its stack, which a migrated pool no longer
 * updates, so it is never used in place of a current escrow that has no price yet.
 * Undefined when the share class has no escrow of the asset, null when the newest escrow carries no price.
 */
function assetPrices(orders: PoolSummaryOrders) {
  const byAsset = new Map<string, PoolSummaryOrders['holdingEscrows']>()
  for (const escrow of orders.holdingEscrows) {
    // `balances()` leaves out an escrow whose asset the indexer does not know.
    if (escrow.assetDecimals === null) continue
    byAsset.set(escrow.assetId, [...(byAsset.get(escrow.assetId) ?? []), escrow])
  }
  const prices = new Map<string, { price: Price | null; decimals: number }>()
  for (const [assetId, escrows] of byAsset) {
    const decimals = escrows[escrows.length - 1]!.assetDecimals!
    if (!escrows.some((escrow) => escrow.hasHolding)) {
      prices.set(assetId, { price: Price.fromFloat(1), decimals })
      continue
    }
    const newest = [...escrows].sort((a, b) => newerVersionFirst(a.escrowProtocolVersion, b.escrowProtocolVersion))[0]!
    prices.set(assetId, { price: newest.assetPrice === null ? null : new Price(newest.assetPrice), decimals })
  }
  return prices
}

/**
 * A share class's order totals, with the arithmetic of `ShareClass.pendingAmounts()`: per linked vault, deposits times
 * the asset price and redemptions as share amounts, each scaled to the pool currency's decimals. They differ from it in
 * three ways: the price is the escrow's indexed one, not the chain's; an asset with deposits and no price makes the
 * totals null where `pendingAmounts()` prices it at 1; and the queued totals are new.
 * @internal
 */
export function shareClassOrderTotals(
  orders: PoolSummaryOrders,
  currencyDecimals: number,
  tokenDecimals: number | null
): ShareClassOrderTotals | null {
  const shareDecimals = tokenDecimals ?? 18
  let pendingInvestments = new Balance(0n, currencyDecimals)
  let queuedInvestments = new Balance(0n, currencyDecimals)
  let approvedInvestments = new Balance(0n, currencyDecimals)
  let pendingRedemptions = new Balance(0n, currencyDecimals)
  let queuedRedemptions = new Balance(0n, currencyDecimals)
  let approvedRedemptions = new Balance(0n, currencyDecimals)
  let unpriced = false

  // The orders are keyed by the asset's own network, which its id carries.
  const keyOf = (assetId: string) => `${assetId}-${new AssetId(assetId).centrifugeId}`
  const prices = assetPrices(orders)
  // A non-zero asset amount whose decimals the indexer does not know cannot be read: null, like a missing price.
  const assetAmount = (amount: string | null, decimals: number | null | undefined): Balance | null => {
    if (decimals == null) return new Balance(amount || '0', 18).toBigInt() === 0n ? new Balance(0n, 18) : null
    return new Balance(amount || '0', decimals)
  }
  const addTo = <T extends Balance | null>(map: Map<string, T>, key: string, amount: T) => {
    const existing = map.has(key) ? map.get(key)! : new Balance(0n, amount?.decimals ?? 18)
    map.set(key, (existing && amount ? existing.add(amount) : null) as T)
  }

  const pendingInvests = new Map<string, Balance | null>()
  for (const row of orders.epochOutstandingInvests) {
    pendingInvests.set(keyOf(row.assetId), assetAmount(row.pendingAssetsAmount, row.assetDecimals))
  }
  const pendingRedeems = new Map<string, Balance>()
  for (const row of orders.epochOutstandingRedeems) {
    pendingRedeems.set(keyOf(row.assetId), new Balance(row.pendingSharesAmount || '0', shareDecimals))
  }
  const approvedInvests = new Map<string, Balance | null>()
  for (const row of orders.epochInvestOrders) {
    if (!row.approvedAt || row.issuedAt) continue
    addTo(approvedInvests, keyOf(row.assetId), assetAmount(row.approvedAssetsAmount, row.assetDecimals))
  }
  const approvedRedeems = new Map<string, Balance>()
  for (const row of orders.epochRedeemOrders) {
    if (!row.approvedAt || row.revokedAt) continue
    addTo(approvedRedeems, keyOf(row.assetId), new Balance(row.approvedSharesAmount || '0', shareDecimals))
  }
  const queuedInvests = new Map<string, Balance | null>()
  for (const row of orders.pendingInvestOrders) {
    // Public-api has no asset on a queued deposit; the escrow that prices it carries the decimals.
    addTo(queuedInvests, keyOf(row.assetId), assetAmount(row.queuedAssetsAmount, prices.get(row.assetId)?.decimals))
  }
  const queuedRedeems = new Map<string, Balance>()
  for (const row of orders.pendingRedeemOrders) {
    addTo(queuedRedeems, keyOf(row.assetId), new Balance(row.queuedSharesAmount || '0', shareDecimals))
  }

  // Every linked vault counts, as in `pendingAmounts()`, so two linked vaults of one asset and network count twice there
  // and here alike.
  for (const vault of orders.vaults.filter((v) => v.status === 'Linked')) {
    const key = `${vault.assetId}-${vault.centrifugeId}`
    const zero = new Balance(0n, 18)
    const pendingInvest = pendingInvests.has(key) ? pendingInvests.get(key)! : zero
    const approvedInvest = approvedInvests.has(key) ? approvedInvests.get(key)! : zero
    const queuedInvest = queuedInvests.has(key) ? queuedInvests.get(key)! : zero

    const deposits = [pendingInvest, approvedInvest, queuedInvest]
    const price = prices.get(vault.assetId)?.price
    if (deposits.some((amount) => amount === null || amount.toBigInt() !== 0n)) {
      if (!price || !pendingInvest || !approvedInvest || !queuedInvest) {
        unpriced = true
      } else {
        pendingInvestments = pendingInvestments.add(pendingInvest.mul(price).scale(currencyDecimals))
        approvedInvestments = approvedInvestments.add(approvedInvest.mul(price).scale(currencyDecimals))
        queuedInvestments = queuedInvestments.add(queuedInvest.mul(price).scale(currencyDecimals))
      }
    }

    pendingRedemptions = pendingRedemptions.add(
      (pendingRedeems.get(key) ?? new Balance(0n, shareDecimals)).scale(currencyDecimals)
    )
    approvedRedemptions = approvedRedemptions.add(
      (approvedRedeems.get(key) ?? new Balance(0n, shareDecimals)).scale(currencyDecimals)
    )
    queuedRedemptions = queuedRedemptions.add(
      (queuedRedeems.get(key) ?? new Balance(0n, shareDecimals)).scale(currencyDecimals)
    )
  }

  if (unpriced) return null
  return {
    pendingInvestments,
    queuedInvestments,
    approvedInvestments,
    pendingRedemptions,
    queuedRedemptions,
    approvedRedemptions,
  }
}
