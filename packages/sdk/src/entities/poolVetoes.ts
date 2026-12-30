import type { PoolAuthorizationSenderRow } from '@centrifuge/queries/core'
import type { HexString } from '../types/index.js'
import type { CentrifugeId } from '../utils/types.js'
import type { PoolRole } from './poolRoles.js'

const CANCELED = 'HUB_REGISTRY_AUTHORIZATION_CANCELED'

/** A cancel of a scheduled authorization that a pool's Supervisor made, on behalf of one of its sentinels. */
export interface PoolVeto {
  /** The hub network the cancel landed on. */
  centrifugeId: CentrifugeId
  /** The canceled authorization, as the log names it. */
  authId: HexString | null
  /** The Supervisor that canceled it, which the log names as caller. */
  supervisor: HexString
  /**
   * The sentinel behind the veto: the transaction's recipient when it is a sentinel of the Supervisor (a sentinel Safe,
   * which the Supervisor sees as caller even when the owner executing it is a sentinel too), else its sender. Matched
   * against every sentinel the Supervisor has had, so a veto keeps its sentinel after a revoke. Null when neither is,
   * as for a relayer or a smart account's bundler, or when the indexer projected the row before it stored the sender.
   */
  sentinel: HexString | null
  /** When the cancel landed, as an ISO-8601 timestamp. */
  vetoedAt: string
  txHash: HexString
}

/**
 * The vetoes among the pool's authorization log: a cancel whose caller is a Supervisor any sentinel row of the pool on
 * that network names. A cancel needs a hub manager, so a Supervisor that canceled was one at the time.
 */
export function toPoolVetoes(rows: PoolAuthorizationSenderRow[], roles: PoolRole[]): PoolVeto[] {
  const sentinels = new Map<string, { supervisor: HexString; holders: Set<string> }>()
  for (const role of roles) {
    if (role.role !== 'Sentinel') continue
    const key = `${role.centrifugeId}:${role.sourceAddress}`
    const entry = sentinels.get(key) ?? { supervisor: role.sourceAddress, holders: new Set<string>() }
    entry.holders.add(role.holder)
    sentinels.set(key, entry)
  }
  return rows.flatMap((row): PoolVeto[] => {
    // In backend mode a response body is handed over as it is, so a row is checked before it is read.
    if (
      typeof row.eventKind !== 'string' ||
      (row.caller !== null && typeof row.caller !== 'string') ||
      typeof row.createdAtTxHash !== 'string' ||
      [row.txSender, row.txTo].some((address) => address !== null && typeof address !== 'string')
    ) {
      throw new Error(`The "poolAuthorizationSenders" entry returned a malformed row: ${JSON.stringify(row)}`)
    }
    if (row.eventKind !== CANCELED || row.caller === null) return []
    const centrifugeId = Number(row.centrifugeId)
    const entry = sentinels.get(`${centrifugeId}:${row.caller.toLowerCase()}`)
    if (!entry) return []
    const sentinel = [row.txTo, row.txSender]
      .map((address) => address?.toLowerCase() ?? null)
      .find((address) => address !== null && entry.holders.has(address))
    return [
      {
        centrifugeId,
        authId: row.authId,
        supervisor: entry.supervisor,
        sentinel: (sentinel ?? null) as HexString | null,
        vetoedAt: row.createdAt,
        txHash: row.createdAtTxHash,
      },
    ]
  })
}
