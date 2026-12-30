import type { PoolRoleKind as PoolRoleLabel, PoolRoleRow } from '@centrifuge/queries/core'
import type { HexString } from '../types/index.js'
import type { ProtocolContract } from './poolRoleContracts.js'
import { ShareClassId, type CentrifugeId } from '../utils/types.js'

/**
 * A role a protocol contract grants for one pool, beside the hub managers (`pool.poolManagers()`): `Bridger` (SpokeRegistry), `GatewayManager` (Gateway), `AdapterManager`
 * (MultiAdapter), `AdapterFailoverSteward` (AdapterFailover) and `Feeder` (OracleValuation), indexed for v3.3;
 * `AccountingTokenMinter` (AccountingToken) and `NavManager` (NAVManager); `HookManager` (a transfer hook, for one
 * share class); `ShareTokenWard` (a ward on the share token itself); `HubRequestManager` (HubRegistry, one per chain
 * it serves) and `RequestManager` (sent by the Hub, applied by the SpokeRegistry), each one holder at a time;
 * `Sentinel` (a pool's Supervisor), v3.3; and `SpokeManager` (the BalanceSheet, the Spoke on v3.3), read from the
 * set `pool.spokeManagers()` reads.
 */
export type PoolRoleKind =
  | 'Bridger'
  | 'GatewayManager'
  | 'AdapterManager'
  | 'AccountingTokenMinter'
  | 'NavManager'
  | 'Feeder'
  | 'AdapterFailoverSteward'
  | 'HookManager'
  | 'ShareTokenWard'
  | 'HubRequestManager'
  | 'RequestManager'
  | 'Sentinel'
  | 'SpokeManager'

const KIND_OF = {
  BRIDGER: 'Bridger',
  GATEWAY_MANAGER: 'GatewayManager',
  ADAPTER_MANAGER: 'AdapterManager',
  ACCOUNTING_TOKEN_MINTER: 'AccountingTokenMinter',
  NAV_MANAGER: 'NavManager',
  FEEDER: 'Feeder',
  ADAPTER_FAILOVER_STEWARD: 'AdapterFailoverSteward',
  HOOK_MANAGER: 'HookManager',
  SHARE_TOKEN_WARD: 'ShareTokenWard',
  HUB_REQUEST_MANAGER: 'HubRequestManager',
  REQUEST_MANAGER: 'RequestManager',
  SENTINEL: 'Sentinel',
} as const satisfies Record<PoolRoleLabel, Exclude<PoolRoleKind, 'SpokeManager'>>

/** The latest state of one pool role on the contract that grants it. */
export interface PoolRole {
  role: PoolRoleKind
  /** The network of the contract that holds the role. */
  centrifugeId: CentrifugeId
  /** The contract that granted it. Two protocol versions on one network each hold their own grants. */
  sourceAddress: HexString
  /** The share class of a `HookManager` or `ShareTokenWard`; null for a role over the whole pool. */
  shareClassId: ShareClassId | null
  /** An address, or the 32 bytes a v3.3 `NavManager`, `Feeder` or hub-sent `RequestManager` names when it is not one. */
  holder: HexString
  /**
   * The other network the role concerns, else the contract's own: where a `NavManager` or `Feeder` sends from, the
   * spoke a hub-sent `RequestManager` sits on, or the network whose requests a `HubRequestManager` handles.
   */
  holderCentrifugeId: CentrifugeId
  /** False once the grant was revoked, or a request manager was replaced; listed only with `includeRevoked`. */
  isEnabled: boolean
  /**
   * For a `HookManager`: whether its hook is the one the share token points at now on that network, since a grant on
   * a hook the token has left has no effect. Null when the indexer holds no hook for the token. For a `Sentinel`:
   * whether its Supervisor is a hub manager of the pool now, since anyone can deploy a Supervisor for a pool and only
   * one the pool made a manager can veto. Null for every other role.
   */
  current: boolean | null
  /** When the role last changed, as an ISO-8601 timestamp; null for a `SpokeManager`, whose indexer row carries no time. */
  updatedAt: string | null
  /**
   * The protocol contract the holder is, from the address book of its network (any protocol version) or the pool's own
   * deployments there (an on/off ramp manager, its OnchainPM, its Supervisor), or the Safe of the network's
   * ProtocolGuardian. Null for a wallet or any other address.
   */
  holderContract: ProtocolContract | null
  /**
   * True when the grant was made by a contract of a protocol version that no longer applies to the pool on that network,
   * such as a v3.2 HubRegistry after the pool moved to v3.3: the grant stands on a contract the pool no longer uses.
   * Listed only with `includeStale`.
   */
  stale: boolean
}

export function toPoolRoles(rows: PoolRoleRow[], includeRevoked: boolean): PoolRole[] {
  return rows.flatMap((row): PoolRole[] => {
    // In backend mode a response body is handed over as it is, so a row is checked before it is read.
    if (typeof row.role !== 'string' || typeof row.isEnabled !== 'boolean' || typeof row.holder !== 'string') {
      throw new Error(
        `The "poolRoles" entry returned a row without a role, a boolean isEnabled or a holder: ${JSON.stringify(row)}`
      )
    }
    // The indexer adds kinds as the protocol grows; one this release does not know is left out, not a failed read.
    const role: PoolRoleKind | undefined = Object.hasOwn(KIND_OF, row.role) ? KIND_OF[row.role] : undefined
    if (role === undefined) return []
    if (!row.isEnabled && !includeRevoked) return []
    const centrifugeId = Number(row.centrifugeId)
    const sourceAddress = row.sourceAddress.toLowerCase() as HexString
    return [
      {
        role,
        centrifugeId,
        sourceAddress,
        shareClassId: row.tokenId === null ? null : new ShareClassId(row.tokenId),
        holder: row.holder.toLowerCase() as HexString,
        holderCentrifugeId: row.holderCentrifugeId === null ? centrifugeId : Number(row.holderCentrifugeId),
        isEnabled: row.isEnabled,
        current:
          role === 'HookManager' && row.currentHook !== null
            ? row.currentHook.toLowerCase() === sourceAddress
            : role === 'Sentinel'
              ? row.sourceIsHubManager === true
              : null,
        updatedAt: row.updatedAt,
        holderContract: null,
        stale: false,
      },
    ]
  })
}
