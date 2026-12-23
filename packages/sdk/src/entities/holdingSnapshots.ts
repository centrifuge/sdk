import type { HoldingEscrowDailySnapshots } from '@centrifuge/queries/core'
import { Balance } from '../utils/BigInt.js'
import { isoInstant } from '../utils/date.js'
import type { HoldingSnapshot } from './ShareClass.js'

/** An hour, like the reports over the daily snapshots: the indexer writes one snapshot per escrow and day. */
export const HOLDING_SNAPSHOTS_POLL_INTERVAL = 60 * 60 * 1000

/** The most snapshots one read returns, the ceiling of the catalogue entry. */
const MAX_LIMIT = 1000

/**
 * The number of snapshots to ask the indexer for, the ceiling when omitted, so an omitted limit and an explicit 1000
 * share one cached query.
 * @throws {RangeError} When the limit is not an integer from 1 to 1000.
 * @internal
 */
export function holdingSnapshotsLimit(limit = MAX_LIMIT): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new RangeError(`holdingSnapshots: "limit" is ${limit}; pass an integer from 1 to ${MAX_LIMIT}.`)
  }
  return limit
}

/**
 * The snapshot rows of one holding escrow in the decimals of its asset's indexer row, in the order the indexer returned
 * them (newest first). An unknown escrow, or one whose asset the indexer has no row for, gives none, as `balances()`
 * leaves such an escrow out. A row without an amount or a readable timestamp fails the read rather than showing as an
 * empty day.
 * @internal
 */
export function toHoldingSnapshots(
  result: HoldingEscrowDailySnapshots | null,
  escrowAddress: string
): HoldingSnapshot[] {
  if (result === null || result.assetDecimals === null) return []
  const decimals = result.assetDecimals
  return result.snapshots.map((row) => {
    const timestamp = isoInstant(row.timestamp)
    if (timestamp === null) {
      throw new Error(
        `The "holdingEscrowDailySnapshots" entry returned timestamp ${JSON.stringify(row.timestamp)} for escrow ` +
          `${escrowAddress}, which is not an ISO-8601 timestamp.`
      )
    }
    if (row.assetAmount == null) {
      throw new Error(
        `The "holdingEscrowDailySnapshots" entry returned a snapshot of escrow ${escrowAddress} at ${row.timestamp} ` +
          `without an amount; refusing to report it as a zero balance.`
      )
    }
    return { timestamp, amount: new Balance(BigInt(row.assetAmount), decimals) }
  })
}
