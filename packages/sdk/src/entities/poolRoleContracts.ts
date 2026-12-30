import type { HexString } from '../types/index.js'
import type { CentrifugeId } from '../utils/types.js'
import type { PoolRole } from './poolRoles.js'

/** A protocol contract a role holder is, as the address book or the pool's own deployments name it. */
export interface ProtocolContract {
  /** The address book's contract key (`batchRequestManager`, `root`, …), or `onOffRampManager`, `onchainPM`, `supervisor`, `protocolGuardianSafe`. */
  key: string
  /** The contract's display name, from {@link protocolContractName}. */
  name: string
  /** The protocol version of an address book entry (`3.3`, `3.2`, …); null for a pool's own deployment or the guardian's Safe. */
  protocolVersion: string | null
}

const NAMES: Record<string, string> = {
  onOffRampManager: 'On/Off Ramp Manager',
  onOfframpManager: 'On/Off Ramp Manager',
  onOffRampFactory: 'On/Off Ramp Factory',
  onOfframpManagerFactory: 'On/Off Ramp Manager Factory',
  onchainPM: 'OnchainPM',
  onchainPMFactory: 'OnchainPM Factory',
  navManager: 'NAV Manager',
  protocolGuardianSafe: 'Protocol Guardian',
  v33Migration: 'v3.3 Migration',
}

/**
 * The display name of a protocol contract, from its address book key (`batchRequestManager`) or its type name
 * (`BatchRequestManager`, as `pool.spokeManagers()` answers): "Batch Request Manager", "On/Off Ramp Manager".
 */
export function protocolContractName(key: string): string {
  const known = NAMES[key.charAt(0).toLowerCase() + key.slice(1)]
  if (known !== undefined) return known
  // A run of capitals is one word: `NAVManager` reads "NAV Manager", `CCIPAdapter` "CCIP Adapter".
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** `v3_3` → `3.3`, `v3` → `3`. */
const versionOf = (abiVersion: string | null | undefined) =>
  typeof abiVersion === 'string' && abiVersion.startsWith('v') ? abiVersion.slice(1).replace(/_/g, '.') : null

/** Whether version `a` (`3.2`) is older than `b` (`3.3`); false when either cannot be read. */
function olderThan(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  if ([...left, ...right].some((part) => !Number.isInteger(part))) return false
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff < 0
  }
  return false
}

/** What one network knows about the addresses a pool's roles name. */
export interface RoleChainContracts {
  /** The address book's entry for an address on the network, of any protocol version. */
  book: (address: HexString) => { contract: string; abiVersion?: string | null } | undefined
  /** Every address the pool's protocol context names on the network; null when it could not be read. */
  poolContracts: ReadonlySet<string> | null
  /** The protocol version that applies to the pool on the network (`3.3`); null when its context could not be read. */
  protocolVersion: string | null
  /** The pool's own deployments on the network (ramps, OnchainPM) and the guardian's Safe, by lowercase address. */
  deployments: ReadonlyMap<string, ProtocolContract>
  /** The BalanceSheet of the protocol version that applies to the pool on the network (the Spoke on v3.3); null when its context could not be read. */
  balanceSheet: HexString | null
}

const isAddress = (value: string) => value.length === 42

/**
 * The roles with their holder's contract and whether their grant is stale: made by an address book contract of a
 * protocol version older than the one that applies to the pool on that network, such as a v3.2 HubRegistry after the
 * pool moved to v3.3. A contract the pool's context names is never stale, since a version reuses contracts of an earlier
 * one (a v3.2 pool's BatchRequestManager is booked as v3.1), and neither is a grant made by a transfer hook, a share
 * token or a Supervisor, which the book does not version for the pool. Stale grants are left out unless `includeStale`.
 * The holder is named on its own network (`holderCentrifugeId`).
 */
export function labelPoolRoles(
  roles: readonly PoolRole[],
  chains: ReadonlyMap<CentrifugeId, RoleChainContracts>,
  includeStale: boolean
): PoolRole[] {
  // The pool's Supervisor on a network is the contract that grants its sentinels there.
  const supervisors = new Set(
    roles
      .filter((role) => role.role === 'Sentinel' && role.isEnabled)
      .map((role) => `${role.centrifugeId}:${role.sourceAddress}`)
  )
  return roles.flatMap((role): PoolRole[] => {
    const chain = chains.get(role.centrifugeId)
    const source = chain?.book(role.sourceAddress)
    const stale =
      !!source &&
      !source.contract.endsWith('Hook') &&
      !chain?.poolContracts?.has(role.sourceAddress) &&
      olderThan(versionOf(source.abiVersion), chain?.protocolVersion ?? null)
    if (stale && !includeStale) return []
    const holderChain = chains.get(role.holderCentrifugeId)
    const isSupervisor = supervisors.has(`${role.holderCentrifugeId}:${role.holder}`)
    return [{ ...role, stale, holderContract: holderContractOf(role.holder, holderChain, isSupervisor) }]
  })
}

function holderContractOf(
  holder: HexString,
  chain: RoleChainContracts | undefined,
  isSupervisor: boolean
): ProtocolContract | null {
  if (!isAddress(holder)) return null
  const deployment = chain?.deployments.get(holder)
  if (deployment) return deployment
  if (isSupervisor) return { key: 'supervisor', name: 'Supervisor', protocolVersion: null }
  const entry = chain?.book(holder)
  if (!entry) return null
  return {
    key: entry.contract,
    name: protocolContractName(entry.contract),
    protocolVersion: versionOf(entry.abiVersion),
  }
}
