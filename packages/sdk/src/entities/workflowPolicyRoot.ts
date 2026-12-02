import { firstValueFrom } from 'rxjs'
import { getContract } from 'viem'
import type { Centrifuge } from '../Centrifuge.js'
import { PolicyRootMismatchError } from '../errors.js'
import type { HexString } from '../types/index.js'
import type { WorkflowPolicyEntry } from '../types/poolMetadata.js'
import type { MarketplaceWorkflow } from '../types/workflow.js'
import { computeWorkflowScriptHash } from '../utils/workflowExecute.js'
import { computePolicyRoot } from './OnchainPM.js'
import type { PoolNetwork } from './PoolNetwork.js'
import type { Pool } from './Pool.js'

/**
 * A leaf of a strategist's policy root, with the metadata entry it belongs to. Returned by
 * {@link Pool.previewPolicyRootReset}.
 */
export type WorkflowPolicyLeaf = { workflowRef: string; scriptHash: HexString }

/**
 * What {@link Pool.resetPolicyRootToMetadata} would sign on one chain, against what the chain enforces. Read it before
 * signing: the reset authorizes every leaf in `leaves`.
 */
export type WorkflowPolicyResetPreview = {
  centrifugeId: number
  onchainPM: HexString
  /** The root the chain enforces now. `bytes32(0)` means the strategist has no policy there. */
  onchainRoot: HexString
  /** The root the leaves recorded in the metadata give, the same leaves a policy edit checks. */
  recordedRoot: HexString
  /**
   * True when `recordedRoot` is `onchainRoot`. Only then are `removed` and `added` exact: the chain holds a root, not
   * its leaves, so otherwise they are measured against what the metadata records, and the chain may hold leaves no
   * entry names.
   */
  recordedMatchesOnchain: boolean
  /** The root the reset signs. */
  root: HexString
  /** The leaves of `root`: each entry the reset keeps, compiled from the definition it was whitelisted from. */
  leaves: WorkflowPolicyLeaf[]
  /** Leaves in `root` that the recorded leaves do not hold. */
  added: WorkflowPolicyLeaf[]
  /** Recorded leaves that `root` drops. */
  removed: WorkflowPolicyLeaf[]
  /**
   * Metadata entries of this chain the reset removes, and why: the workflow is not in the catalog it was whitelisted
   * from (that catalog was read), or its definition changed since. A catalog that cannot be read or a leaf that fails
   * to compile refuses the reset instead.
   */
  dropped: { workflowRef: string; reason: string }[]
  /**
   * Metadata entries whose chain is unknown (no recorded `centrifugeId` and no catalog places them). The reset leaves
   * them in the metadata and out of `root`. Entries recorded on another chain are left as they are and not listed.
   */
  untouched: { workflowRef: string; reason: string }[]
}

/**
 * Reject a catalog entry that no longer matches what a policy entry pinned when it was whitelisted.
 *
 * A policy entry stores a name (`workflowRef`) plus the artifact it was approved against (`workflowId`, `version`,
 * `catalogCid`). The catalog is republished with regenerated ids, so resolving by name alone would let an edit re-sign
 * a root over a different script than the one that was reviewed. `workflowId` is the catalog's hash of the definition
 * before a pool's configurable values are pinned in, so it identifies the definition rather than the leaf.
 *
 * Entries written before these fields existed carry no pin and are resolved by name.
 * @internal
 */
export function pinnedArtifactDrift(entry: WorkflowPolicyEntry, workflow: MarketplaceWorkflow): string | null {
  if (entry.workflowId && workflow.workflowId && entry.workflowId.toLowerCase() !== workflow.workflowId.toLowerCase()) {
    return (
      `Workflow "${entry.workflowRef}" changed in the catalog since it was whitelisted ` +
      `(pinned workflowId ${entry.workflowId}, catalog has ${workflow.workflowId}).`
    )
  }

  if (entry.version != null && workflow.version != null && entry.version !== workflow.version) {
    return (
      `Workflow "${entry.workflowRef}" is pinned to catalog version ${entry.version} but the ` +
      `catalog now serves version ${workflow.version}.`
    )
  }

  return null
}

/** A metadata entry with the definition it was whitelisted from, when that can still be read, and its chain. */
export type ResolvedPolicyEntry = {
  entry: WorkflowPolicyEntry
  /** The definition the entry was whitelisted from: its pinned catalog's, or the current one for an unpinned entry. */
  workflow?: MarketplaceWorkflow
  /** Why `workflow` is missing. */
  reason?: string
  /**
   * Set when the catalog the entry was whitelisted from could not be read. Unlike the other reasons this may pass, so
   * it never counts as the workflow having left the catalog.
   */
  readError?: string
  /** The recorded `centrifugeId`, else the one of the definition's chain. Null when neither is known. */
  centrifugeId: number | null
}

/**
 * Resolve each entry against the catalog it was whitelisted from: `catalogCid` when pinned, else the current catalog by
 * name with the `workflowId`/`version` check.
 * @internal
 */
export async function resolvePolicyEntries(
  centrifuge: Centrifuge,
  entries: WorkflowPolicyEntry[],
  currentCatalog: MarketplaceWorkflow[]
): Promise<ResolvedPolicyEntry[]> {
  const currentCid = centrifuge.workflowMarketplaceCid()
  const idCache = new Map<number, number>()
  const centrifugeIdOf = async (chainId: number) => {
    let id = idCache.get(chainId)
    if (id == null) {
      id = await firstValueFrom(centrifuge.id(chainId))
      idCache.set(chainId, id)
    }
    return id
  }

  const resolved: ResolvedPolicyEntry[] = []
  for (const entry of entries) {
    let catalog = currentCatalog
    let reason: string | undefined
    let readError: string | undefined
    if (entry.catalogCid && entry.catalogCid !== currentCid) {
      try {
        catalog = await firstValueFrom(centrifuge.workflowMarketplace(entry.catalogCid))
      } catch (error) {
        catalog = []
        readError = reason =
          `Workflow "${entry.workflowRef}": the catalog it was whitelisted from (${entry.catalogCid}) could not be ` +
          `read. ${error instanceof Error ? error.message : String(error)}`
      }
    }
    let workflow = catalog.find((candidate) => candidate.workflowRef === entry.workflowRef)
    if (!workflow && !reason) {
      reason = entry.catalogCid
        ? `Workflow "${entry.workflowRef}" is not in the catalog it was whitelisted from (${entry.catalogCid}).`
        : `Workflow "${entry.workflowRef}" is no longer in the marketplace catalog.`
    }
    const drift = workflow ? pinnedArtifactDrift(entry, workflow) : null
    if (drift) {
      reason = drift
      workflow = undefined
    }

    const chainId =
      workflow?.chainId ?? currentCatalog.find((candidate) => candidate.workflowRef === entry.workflowRef)?.chainId
    const centrifugeId = entry.centrifugeId ?? (chainId != null ? await centrifugeIdOf(chainId) : null)
    resolved.push({ entry, workflow, reason, readError, centrifugeId })
  }
  return resolved
}

/** What a leaf is compiled against on one chain. */
export type LeafContext = {
  centrifuge: Centrifuge
  network: PoolNetwork
  strategist: HexString
  /** The share class an entry that records none is compiled under. */
  scId: HexString
  poolEscrowAddress: HexString
}

/** One entry's leaf in the root the chain should already enforce, or null with the reason it cannot be known. */
export type EnforcedLeaf = { entry: WorkflowPolicyEntry; scriptHash: HexString | null; reason?: string }

/**
 * The leaves a strategist's root on one chain was signed over, as far as the metadata says: the `scriptHash` recorded
 * with the entry, else the leaf compiled from the definition it was whitelisted from. An entry with neither gives no
 * leaf.
 *
 * A recorded leaf or recorded `poolContext` is safe to use here only because {@link assertRootReproduces} compares the
 * whole set with the chain's root before anything is signed: a set that reproduces the root authorizes nothing new.
 * @internal
 */
export async function enforcedLeaves(context: LeafContext, resolved: ResolvedPolicyEntry[]): Promise<EnforcedLeaf[]> {
  return Promise.all(
    resolved.map(async ({ entry, workflow, reason }): Promise<EnforcedLeaf> => {
      if (entry.scriptHash) return { entry, scriptHash: entry.scriptHash }
      if (!workflow) return { entry, scriptHash: null, reason }
      try {
        const { scriptHash } = await compileLeaf(context, entry, workflow, { allowRecordedContext: true })
        return { entry, scriptHash }
      } catch (error) {
        return {
          entry,
          scriptHash: null,
          reason: `Workflow "${entry.workflowRef}" could not be compiled: ${(error as Error).message}`,
        }
      }
    })
  )
}

/**
 * Compile an entry's leaf from `workflow`. Root construction leaves `allowRecordedContext` off: a metadata-supplied
 * `$onchainPM` or `$onOffRamp` would let whoever wrote the metadata choose addresses inside the script a root
 * authorizes.
 * @internal
 */
export async function compileLeaf(
  context: LeafContext,
  entry: Pick<WorkflowPolicyEntry, 'configurableValues' | 'excludedActions' | 'scId' | 'poolContext'>,
  workflow: MarketplaceWorkflow,
  options: { allowRecordedContext?: boolean } = {}
) {
  return computeWorkflowScriptHash({
    centrifuge: context.centrifuge,
    network: context.network,
    workflow,
    strategist: context.strategist,
    poolEscrowAddress: context.poolEscrowAddress,
    scId: entry.scId ?? context.scId,
    configurableValues: (entry.configurableValues ?? {}) as Record<string, HexString>,
    excludedActions: entry.excludedActions ?? [],
    recordedPoolContext: options.allowRecordedContext ? entry.poolContext : undefined,
  })
}

/** The root `OnchainPM.policy(strategist)` holds on a chain, read now. @internal */
export async function readPolicyRoot(
  pool: Pool,
  centrifugeId: number,
  onchainPM: HexString,
  strategist: HexString
): Promise<HexString> {
  const client = await firstValueFrom(pool._root.getClient(centrifugeId))
  const { contractAbis: ABI } = await firstValueFrom(pool._root.protocolContext({ poolId: pool.id, centrifugeId }))
  return (await getContract({ address: onchainPM, abi: ABI.OnchainPM, client }).read.policy([strategist])) as HexString
}

/**
 * Refuse a policy write unless the leaves it starts from give the root the chain enforces. A write re-signs every leaf
 * it keeps, so a set that does not reproduce the root would authorize scripts nobody reviewed, or promote an entry that
 * was in the metadata but never enforced. No entries and a zero root agree.
 * @throws {@link PolicyRootMismatchError}
 * @internal
 */
export async function assertRootReproduces(input: {
  pool: Pool
  centrifugeId: number
  onchainPM: HexString
  strategist: HexString
  leaves: EnforcedLeaf[]
  /** The strategist group's `updatedAt` in the pool metadata. */
  policyUpdatedAt?: string
}): Promise<HexString> {
  const { pool, centrifugeId, onchainPM, strategist, leaves, policyUpdatedAt } = input
  const onchainRoot = await readPolicyRoot(pool, centrifugeId, onchainPM, strategist)
  const recordedRoot = await computePolicyRoot(knownHashes(leaves))
  if (recordedRoot.toLowerCase() === onchainRoot.toLowerCase()) return onchainRoot

  const unknownLeaves = leaves.flatMap((leaf) =>
    leaf.scriptHash
      ? []
      : [
          {
            workflowRef: leaf.entry.workflowRef,
            reason: leaf.reason ?? `Workflow "${leaf.entry.workflowRef}" gives no leaf.`,
          },
        ]
  )
  const edited = policyUpdatedAt ? ` (the metadata records the last edit at ${policyUpdatedAt})` : ''
  throw new PolicyRootMismatchError(
    [
      `The policy root of strategist ${strategist} on centrifugeId ${centrifugeId} is ${onchainRoot}, but the ` +
        `entries recorded in the pool metadata give ${recordedRoot}, so this write would re-sign leaves the chain ` +
        `does not enforce. Nothing was signed.`,
      ...unknownLeaves.map((leaf) => leaf.reason),
      `If this policy was edited moments ago${edited}, that edit's root update may still be on its way from the hub ` +
        `to this chain, which keeps the old root until it lands: wait for it to land and try again, and do not reset ` +
        `the root while it is in flight.`,
      `Otherwise check it with pool.verifyWorkflowPolicy(strategist). Remove an entry that left the catalog with ` +
        `pool.removeFromPolicy, or set the root to the metadata with pool.previewPolicyRootReset and ` +
        `pool.resetPolicyRootToMetadata.`,
    ].join(' '),
    { strategist, centrifugeId, onchainRoot, recordedRoot, unknownLeaves, policyUpdatedAt }
  )
}

/** @internal */
export function knownHashes(leaves: { scriptHash: HexString | null }[]): HexString[] {
  return leaves.flatMap((leaf) => (leaf.scriptHash ? [leaf.scriptHash] : []))
}

/** @internal */
export function leafDiff(
  from: WorkflowPolicyLeaf[],
  to: WorkflowPolicyLeaf[]
): { added: WorkflowPolicyLeaf[]; removed: WorkflowPolicyLeaf[] } {
  const fromSet = new Set(from.map((leaf) => leaf.scriptHash.toLowerCase()))
  const toSet = new Set(to.map((leaf) => leaf.scriptHash.toLowerCase()))
  return {
    added: to.filter((leaf) => !fromSet.has(leaf.scriptHash.toLowerCase())),
    removed: from.filter((leaf) => !toSet.has(leaf.scriptHash.toLowerCase())),
  }
}
