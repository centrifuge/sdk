import type { OnchainPmExecutionRow } from '@centrifuge/queries/core'
import type { HexString } from '../types/index.js'
import { isoInstant } from '../utils/date.js'
import type { CentrifugeId } from '../utils/types.js'

/** A strategist's script run on one of a pool's OnchainPMs, as the indexer recorded it. */
export interface OnchainPMExecution {
  /** The network of the OnchainPM that ran the script. */
  centrifugeId: CentrifugeId
  /** The strategist whose policy allowed the script. */
  strategistAddress: HexString
  /** The hash of the script the OnchainPM committed to. */
  scriptHash: HexString
  /** The block time of the run. */
  createdAt: Date
  /** The transaction that ran the script. */
  transactionHash: HexString
  /** The index of the run's `ExecuteScript` log in its block. */
  logIndex: number
}

/** The page ceiling of the catalogue entry, and the default. */
const ONCHAIN_PM_EXECUTIONS_MAX = 1000

/**
 * The `limit` option, defaulted.
 * @throws {RangeError} When it is not a whole number from 1 to {@link ONCHAIN_PM_EXECUTIONS_MAX}.
 * @internal
 */
export function onchainPMExecutionsLimit(limit: number | undefined): number {
  if (limit === undefined) return ONCHAIN_PM_EXECUTIONS_MAX
  if (!Number.isInteger(limit) || limit < 1 || limit > ONCHAIN_PM_EXECUTIONS_MAX) {
    throw new RangeError(
      `onchainPMExecutions: "limit" must be a whole number from 1 to ${ONCHAIN_PM_EXECUTIONS_MAX}, got ${limit}.`
    )
  }
  return limit
}

/** @internal */
export function toOnchainPMExecutions(rows: readonly OnchainPmExecutionRow[]): OnchainPMExecution[] {
  return rows.map((row) => {
    const createdAt = isoInstant(row.createdAt)
    if (createdAt === null) {
      throw new Error(
        `The "onchainPmExecutions" entry returned createdAt ${JSON.stringify(row.createdAt)}, which is not an ISO-8601 timestamp.`
      )
    }
    return {
      centrifugeId: Number(row.centrifugeId),
      strategistAddress: row.strategistAddress.toLowerCase() as HexString,
      scriptHash: row.scriptHash.toLowerCase() as HexString,
      createdAt,
      transactionHash: row.createdAtTxHash.toLowerCase() as HexString,
      logIndex: row.logIndex,
    }
  })
}
