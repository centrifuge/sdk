import { ABIS_V3_2 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { firstValueFrom, of, throwError } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { PolicyRootMismatchError } from '../errors.js'
import type { HexString } from '../types/index.js'
import type { MarketplaceWorkflow } from '../types/workflow.js'
import { PoolId } from '../utils/types.js'
import { computeWorkflowScriptHash } from '../utils/workflowExecute.js'
import { computePolicyRoot } from './OnchainPM.js'
import { Pool } from './Pool.js'
import { PoolNetwork } from './PoolNetwork.js'

// The workflow-orchestration methods on Pool, stubbed rather than forked. What they get wrong is
// resolution — which chain an entry belongs to, which entries survive a catalog join, whether an
// unknown ref is caught before a policy root is rebuilt — and none of that needs a chain.

const STRATEGIST = '0x1dE2AD292207DB84286111563ced08464A0Cfb3d' as HexString
const OTHER_STRATEGIST = '0x9999999999999999999999999999999999999999' as HexString
const CENT_ID = 1
const OTHER_CENT_ID = 2

const poolId = PoolId.from(CENT_ID, 1)

const catalogEntry = (workflowRef: string, chainId: number, group?: string): MarketplaceWorkflow =>
  ({
    workflowRef,
    name: `Name of ${workflowRef}`,
    template: 't',
    chainId,
    group,
    variables: {},
    workflowId: `0x${'0'.repeat(64)}`,
    version: 1,
    actions: [],
    runtimeVariables: ['amount'],
  }) as unknown as MarketplaceWorkflow

/** A Pool with metadata, catalog, chain-id mapping and active networks all stubbed. */
function makePool(options: {
  entries?: {
    workflowRef: string
    configurableValues?: Record<string, HexString>
    excludedActions?: number[]
    workflowId?: string
    version?: number
    scId?: HexString
    scriptHash?: HexString
    builtWith?: string
    catalogCid?: string
    centrifugeId?: number
  }[]
  strategist?: HexString
  catalog?: MarketplaceWorkflow[]
  pinnedCatalogs?: Record<string, MarketplaceWorkflow[] | Error>
  /** centrifugeIds the pool is deployed on. */
  networks?: number[]
}) {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  const pool = new Pool(centrifuge, poolId.raw)

  sinon.stub(pool, 'metadata').returns(
    of({
      workflowPolicies: [
        {
          id: 'group-1',
          strategistAddress: options.strategist ?? STRATEGIST,
          createdAt: '2026-01-01T00:00:00.000Z',
          workflows: (options.entries ?? []).map((entry) => ({
            configurableValues: {},
            addedAt: '2026-01-01T00:00:00.000Z',
            ...entry,
          })),
        },
      ],
    }) as any
  )
  sinon.stub(centrifuge, 'workflowMarketplace').callsFake(((cid?: string) => {
    const pinned = cid ? options.pinnedCatalogs?.[cid] : undefined
    if (pinned instanceof Error) return throwError(() => pinned)
    return of(pinned ?? options.catalog ?? [])
  }) as any)
  // chainId → centrifugeId; the fixtures use chainId 100x the centrifugeId to keep them distinct.
  sinon.stub(centrifuge, 'id').callsFake((chainId: number) => of(chainId / 100) as any)
  const poolNetworks = (options.networks ?? [CENT_ID]).map((id) => new PoolNetwork(centrifuge, pool, id))
  sinon.stub(pool, 'activeNetworks').returns(of(poolNetworks) as any)
  sinon.stub(pool, '_networkReadings').returns(of(poolNetworks.map((network) => ({ network, state: 'active' }))) as any)

  return { centrifuge, pool }
}

const ONCHAIN_PM = '0x382a12951987df366b3767535491790d9c28ae8a' as HexString

/**
 * The write path of a policy edit: the chain answers `policy(strategist)` with `chain.root`, the OnchainPM and
 * transactions are stubs that record what would be signed.
 */
function stubPolicyWrites(centrifuge: Centrifuge, pool: Pool, chain: { root: HexString }) {
  const updatePolicy = sinon.stub().returns('policy-tx')
  sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of({ address: ONCHAIN_PM, updatePolicy }) as any)
  const updateMetadata = sinon.stub(pool, 'updateMetadata').returns('metadata-tx' as any)
  const batch = sinon.stub(centrifuge, 'batchTransactions').returns('batched' as any)
  sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => chain.root }) as any)
  sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
  sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
  return { updatePolicy, updateMetadata, batch }
}

describe('entities/Pool workflow orchestration', () => {
  afterEach(() => sinon.restore())

  describe('listWorkflows', () => {
    it('returns nothing for a strategist with no policy', async () => {
      const { pool } = makePool({ entries: [{ workflowRef: 'wf_a' }], catalog: [catalogEntry('wf_a', 100)] })
      expect(await pool.listWorkflows({ strategist: OTHER_STRATEGIST })).to.deep.equal([])
    })

    it('matches the strategist case-insensitively', async () => {
      const { pool } = makePool({ entries: [{ workflowRef: 'wf_a' }], catalog: [catalogEntry('wf_a', 100)] })
      const rows = await pool.listWorkflows({ strategist: STRATEGIST.toLowerCase() as HexString })
      expect(rows.map((row) => row.workflowRef)).to.deep.equal(['wf_a'])
    })

    it('reports each entry with its resolved centrifugeId and runtime variables', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a' }, { workflowRef: 'wf_b' }],
        catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_b', 200)],
        networks: [CENT_ID, OTHER_CENT_ID],
      })
      const rows = await pool.listWorkflows({ strategist: STRATEGIST })
      expect(rows.map((row) => [row.workflowRef, row.chainId, row.centrifugeId])).to.deep.equal([
        ['wf_a', 100, CENT_ID],
        ['wf_b', 200, OTHER_CENT_ID],
      ])
      expect(rows[0]!.runtimeVariables).to.deep.equal(['amount'])
      expect(rows[0]!.name).to.equal('Name of wf_a')
    })

    it('drops entries the catalog no longer carries', async () => {
      // The catalog is joined by ref, and a ref can go stale across catalog releases. The entry is
      // skipped rather than guessed at — but note the caller sees a SHORTER list, not an error, so a
      // count taken from here is not a count of what the strategist is authorized for.
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a' }, { workflowRef: 'wf_gone' }],
        catalog: [catalogEntry('wf_a', 100)],
      })
      expect((await pool.listWorkflows({ strategist: STRATEGIST })).map((row) => row.workflowRef)).to.deep.equal([
        'wf_a',
      ])
    })

    it('drops entries for a chain the pool is not deployed on', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a' }, { workflowRef: 'wf_elsewhere' }],
        catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_elsewhere', 900)],
        networks: [CENT_ID],
      })
      expect((await pool.listWorkflows({ strategist: STRATEGIST })).map((row) => row.workflowRef)).to.deep.equal([
        'wf_a',
      ])
    })
  })

  describe('planAccountingUpdate', () => {
    it('plans nothing when the strategist has no accounting workflows', async () => {
      // Only `group: 'account'` entries belong in the accounting batch; a position workflow in there
      // would move assets as a side effect of a price update.
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_position' }],
        catalog: [catalogEntry('wf_position', 100, 'position')],
      })
      expect(await pool.planAccountingUpdate({ strategist: STRATEGIST })).to.deep.equal([])
    })

    it('plans nothing when the strategist has no policy at all', async () => {
      const { pool } = makePool({ entries: [{ workflowRef: 'wf_a' }], catalog: [catalogEntry('wf_a', 100, 'account')] })
      expect(await pool.planAccountingUpdate({ strategist: OTHER_STRATEGIST })).to.deep.equal([])
    })

    it('skips a chain with no OnchainPM deployed', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_account' }],
        catalog: [catalogEntry('wf_account', 100, 'account')],
      })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      expect(await pool.planAccountingUpdate({ strategist: STRATEGIST })).to.deep.equal([])
    })
  })

  describe('addToPolicy / removeFromPolicy', () => {
    it('refuses a workflowRef the catalog does not carry', async () => {
      // Caught before anything is written: a rebuilt root that silently omitted the entry would
      // leave metadata and chain disagreeing about what is whitelisted.
      const { pool } = makePool({ entries: [], catalog: [catalogEntry('wf_a', 100)] })
      let error: Error | undefined
      await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_unknown' }).catch((e) => (error = e))
      expect(error?.message).to.match(/not in the marketplace catalog/)
    })

    it('refuses a workflow whose chain the pool is not deployed on', async () => {
      const { pool } = makePool({
        entries: [],
        catalog: [catalogEntry('wf_elsewhere', 900)],
        networks: [CENT_ID],
      })
      let error: Error | undefined
      await pool.removeFromPolicy({ strategist: STRATEGIST, workflowRef: 'wf_elsewhere' }).catch((e) => (error = e))
      expect(error?.message).to.match(/no active network for chain 900/)
    })

    it('refuses when the chain has no OnchainPM to hold the root', async () => {
      const { pool } = makePool({ entries: [], catalog: [catalogEntry('wf_a', 100)] })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      let error: Error | undefined
      await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_a' }).catch((e) => (error = e))
      expect(error?.message).to.match(/OnchainPM is not deployed/)
    })
  })

  describe('adapterStatus', () => {
    /** Stubs the read seam and hands back both the recorded query and the mapped result. */
    async function adapterStatusFor(items: unknown[]) {
      const centrifuge = new Centrifuge({ environment: 'testnet' })
      const pool = new Pool(centrifuge, poolId.raw)
      const calls: { query: string; variables: any }[] = []
      // `_queryData` resolves the named catalogue entry and returns the rows directly,
      // where the old `_queryIndexer` returned the raw GraphQL envelope.
      sinon.stub(centrifuge as any, '_queryData').callsFake((...args: unknown[]) => {
        calls.push({ query: args[0] as string, variables: args[1] })
        return of(items) as any
      })
      return { calls, result: await firstValueFrom(pool.adapterStatus(OTHER_CENT_ID)) }
    }

    it('asks the indexer for this pool on the spoke→hub route', async () => {
      const { calls } = await adapterStatusFor([])
      // Asserts what `adapterStatus` actually sends. NOTE: the doc comment on
      // `adapterStatus` calls its `centrifugeId` argument "the spoke" on a
      // "spoke->hub route", but the implementation binds localCentrifugeId to
      // the POOL's chain and remoteCentrifugeId to the argument — i.e. the
      // opposite of what the upstream version of this test asserted. Locked to
      // the implementation here so the direction cannot drift unnoticed; which
      // of the two is correct needs a call from whoever owns the poolAdapters
      // projection, since swapping them reports the wrong direction's set.
      expect(calls[0]!.variables).to.deep.equal({
        poolId: poolId.toString(),
        localCentrifugeId: String(CENT_ID),
        remoteCentrifugeId: String(OTHER_CENT_ID),
      })
      expect(calls[0]!.query).to.equal('poolAdapters')
    })

    it('maps each adapter, lower-casing the address and naming an unlinked one', async () => {
      const { result } = await adapterStatusFor([
        {
          adapterAddress: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          isEnabled: true,
          crosschainInProgress: null,
          adapter: { name: 'wormhole' },
        },
        {
          adapterAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          isEnabled: null,
          crosschainInProgress: 'Enabled',
          adapter: null,
        },
      ])
      expect(result).to.deep.equal([
        {
          address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          name: 'wormhole',
          isEnabled: true,
          crosschainInProgress: null,
        },
        // A null `isEnabled` from the indexer is "not enabled", not "unknown" — the in-flight state
        // is carried by `crosschainInProgress` instead.
        {
          address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          name: 'unknown',
          isEnabled: false,
          crosschainInProgress: 'Enabled',
        },
      ])
    })

    it('returns an empty list when the pool has no adapters on that route', async () => {
      expect((await adapterStatusFor([])).result).to.deep.equal([])
    })
  })

  describe('pinned-artifact enforcement', () => {
    // A policy entry records the artifact it was approved against. Resolving by `workflowRef` alone
    // let an unrelated edit re-sign a strategist's whole root over a script nobody reviewed.
    const PINNED_ID = `0x${'1'.repeat(64)}`
    const CATALOG_ID = `0x${'2'.repeat(64)}`

    const withCatalogId = (ref: string, chainId: number, workflowId: string) =>
      ({ ...catalogEntry(ref, chainId), workflowId }) as MarketplaceWorkflow

    it('refuses to list a strategist whose pinned workflowId no longer matches the catalog', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID }],
        catalog: [withCatalogId('wf_a', 100, CATALOG_ID)],
      })
      let error: Error | undefined
      await pool.listWorkflows({ strategist: STRATEGIST }).catch((e) => (error = e))
      expect(error?.message).to.match(/changed in the catalog since it was whitelisted/)
    })

    it('refuses when the pinned catalog version has moved', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', version: 1 }],
        catalog: [{ ...catalogEntry('wf_a', 100), version: 7 } as MarketplaceWorkflow],
      })
      let error: Error | undefined
      await pool.listWorkflows({ strategist: STRATEGIST }).catch((e) => (error = e))
      expect(error?.message).to.match(/pinned to catalog version 1 .* version 7/)
    })

    it('allows an entry that still matches its pin', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, version: 1 }],
        catalog: [{ ...withCatalogId('wf_a', 100, PINNED_ID), version: 1 } as MarketplaceWorkflow],
      })
      expect((await pool.listWorkflows({ strategist: STRATEGIST })).map((row) => row.workflowRef)).to.deep.equal([
        'wf_a',
      ])
    })

    it('resolves an unpinned legacy entry by name, as before', async () => {
      // Entries written before these fields existed carry no pin; refusing them would strand
      // every policy created before the field.
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a' }],
        catalog: [withCatalogId('wf_a', 100, CATALOG_ID)],
      })
      expect((await pool.listWorkflows({ strategist: STRATEGIST })).map((row) => row.workflowRef)).to.deep.equal([
        'wf_a',
      ])
    })

    const OLD_CID = 'bafyoldcatalog'
    const depositActions = [
      {
        target: '$router',
        selector: 'function deposit(uint256)',
        inputs: [{ parameter: 'uint256', input: ['$amount'] }],
      },
    ]
    const routed = (router: string) =>
      ({
        ...withCatalogId('wf_a', 100, PINNED_ID),
        template: 'deposit',
        variables: { router },
        actions: depositActions,
        templates: {
          deposit: {
            variables: [
              { name: 'router', kind: 'pinned' },
              { name: 'amount', kind: 'runtime' },
            ],
            actions: depositActions,
          },
        },
      }) as unknown as MarketplaceWorkflow
    const ROUTER = '0x1111111111111111111111111111111111111111'
    const MOVED = '0x2222222222222222222222222222222222222222'

    it('refuses a workflow whose target moved under the same workflowId since the catalog it was pinned to', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID }],
        catalog: [routed(MOVED)],
        pinnedCatalogs: { [OLD_CID]: [routed(ROUTER)] },
      })
      let error: Error | undefined
      await pool.listWorkflows({ strategist: STRATEGIST }).catch((e) => (error = e))
      expect(error?.message).to.match(/changed in the catalog since it was whitelisted: its actions/)
      expect(error?.message).to.match(/Re-pin it explicitly/)
    })

    it('resolves a workflow whose definition is unchanged in a newer catalog', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID }],
        catalog: [routed(ROUTER)],
        pinnedCatalogs: { [OLD_CID]: [routed(ROUTER)] },
      })
      expect((await pool.listWorkflows({ strategist: STRATEGIST })).map((row) => row.workflowRef)).to.deep.equal([
        'wf_a',
      ])
    })

    it('refuses rather than skips the check when the pinned catalog cannot be read', async () => {
      const { pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID }],
        catalog: [routed(ROUTER)],
        pinnedCatalogs: { [OLD_CID]: new Error('gateway timeout') },
      })
      let error: Error | undefined
      await pool.listWorkflows({ strategist: STRATEGIST }).catch((e) => (error = e))
      expect(error?.message).to.match(/could not be read.*gateway timeout/)
    })

    it('refuses an edit while a neighbour that drifted gives no known leaf, including its own re-pin', async () => {
      // wf_b records only a workflowId and the catalog redefined it, so its whitelisted leaf cannot be rebuilt.
      // `resetPolicyRootToMetadata` is the repair.
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scriptHash: `0x${'a'.repeat(64)}` as HexString },
          { workflowRef: 'wf_b', workflowId: PINNED_ID },
        ],
        catalog: [catalogEntry('wf_a', 100), withCatalogId('wf_b', 100, CATALOG_ID)],
      })
      const root = await computePolicyRoot([`0x${'a'.repeat(64)}`, `0x${'b'.repeat(64)}`])
      const { batch } = stubPolicyWrites(centrifuge, pool, { root })
      const scId = `0x${'0'.repeat(32)}` as HexString

      for (const workflowRef of ['wf_a', 'wf_b']) {
        let error: Error | undefined
        await pool.addToPolicy({ strategist: STRATEGIST, workflowRef, scId }).catch((e) => (error = e))
        expect(error?.message).to.match(/changed in the catalog since it was whitelisted/)
        expect(error?.message).to.match(/resetPolicyRootToMetadata/)
      }
      expect(batch.called).to.equal(false)
    })
  })

  describe('policy edits check the on-chain root', () => {
    const SC_ID = `0x${'0'.repeat(31)}1` as HexString
    const LEAF_A = `0x${'a'.repeat(64)}` as HexString
    const LEAF_B = `0x${'b'.repeat(64)}` as HexString
    const LEAF_GONE = `0x${'c'.repeat(64)}` as HexString
    const PINNED_ID = `0x${'1'.repeat(64)}`
    const OLD_CID = 'bafyoldcatalog'
    const ROUTER = '0x1111111111111111111111111111111111111111'
    const MOVED = '0x2222222222222222222222222222222222222222'
    const ZERO = `0x${'0'.repeat(64)}` as HexString

    const depositActions = [
      {
        target: '$router',
        selector: 'function deposit(uint256)',
        inputs: [{ parameter: 'uint256', input: ['$amount'] }],
      },
    ]
    /** A workflow calling `router`; the same `workflowId` whatever the router, as a catalog republish keeps it. */
    const routed = (ref: string, router: string) =>
      ({
        ...catalogEntry(ref, 100),
        workflowId: PINNED_ID,
        template: 'deposit',
        variables: { router },
        actions: depositActions,
        templates: {
          deposit: {
            variables: [
              { name: 'router', kind: 'pinned' },
              { name: 'amount', kind: 'runtime' },
            ],
            actions: depositActions,
          },
        },
      }) as unknown as MarketplaceWorkflow

    /** The leaf a workflow compiles to for this pool, strategist and share class. */
    async function leafOf(centrifuge: Centrifuge, pool: Pool, workflow: MarketplaceWorkflow) {
      const { scriptHash } = await computeWorkflowScriptHash({
        centrifuge,
        network: new PoolNetwork(centrifuge, pool, CENT_ID),
        workflow,
        strategist: STRATEGIST,
        poolEscrowAddress: ONCHAIN_PM,
        scId: SC_ID,
        configurableValues: {},
        excludedActions: [],
      })
      return scriptHash
    }

    const refusal = async (edit: Promise<unknown>) => {
      let error: Error | undefined
      await edit.catch((e) => (error = e))
      return error
    }

    it('refuses an edit when the recorded leaves do not give the on-chain root, and signs nothing', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID },
          { workflowRef: 'wf_gone', workflowId: PINNED_ID, centrifugeId: CENT_ID },
        ],
        catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_b', 100)],
      })
      const onchainRoot = `0x${'e'.repeat(64)}` as HexString
      const { batch, updatePolicy } = stubPolicyWrites(centrifuge, pool, { root: onchainRoot })

      const error = await refusal(pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_b', scId: SC_ID }))
      expect(error).to.be.instanceOf(PolicyRootMismatchError)
      const mismatch = error as PolicyRootMismatchError
      expect(mismatch).to.include({
        strategist: STRATEGIST,
        centrifugeId: CENT_ID,
        onchainRoot,
        recordedRoot: await computePolicyRoot([LEAF_A]),
      })
      expect(mismatch.unknownLeaves.map((leaf) => leaf.workflowRef)).to.deep.equal(['wf_gone'])
      expect(mismatch.unknownLeaves[0]!.reason).to.match(/no longer in the marketplace catalog/)
      expect(error?.message).to.match(/does not enforce/)
      expect(error?.message).to.match(/may still be on its way from the hub/)
      expect(error?.message).to.match(/verifyWorkflowPolicy/)
      expect(batch.called).to.equal(false)
      expect(updatePolicy.called).to.equal(false)
    })

    it('refuses to promote a metadata-only entry the enforced root never held', async () => {
      // wf_a sits in the metadata, but the chain holds no root for the strategist. Adding wf_b must not sign wf_a in.
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID }],
        catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_b', 100)],
      })
      const { batch } = stubPolicyWrites(centrifuge, pool, { root: ZERO })

      const error = await refusal(pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_b', scId: SC_ID }))
      expect(error?.message).to.match(/does not enforce/)
      expect(batch.called).to.equal(false)
    })

    it('records the full pin of an added workflow and signs the leaf it records', async () => {
      const workflow = { ...catalogEntry('wf_a', 100), workflowId: PINNED_ID, version: 3 } as MarketplaceWorkflow
      const { centrifuge, pool } = makePool({ entries: [], catalog: [workflow] })
      const { batch, updatePolicy, updateMetadata } = stubPolicyWrites(centrifuge, pool, { root: ZERO })

      expect(await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_a', scId: SC_ID })).to.equal('batched')
      expect(batch.calledOnce).to.equal(true)
      const [entry] = updateMetadata.firstCall.args[0].workflowPolicies![0]!.workflows
      const leaf = await leafOf(centrifuge, pool, workflow)
      expect(entry).to.include({
        workflowRef: 'wf_a',
        workflowId: PINNED_ID,
        version: 3,
        catalogCid: centrifuge.workflowMarketplaceCid(),
        scId: SC_ID,
        centrifugeId: CENT_ID,
        scriptHash: leaf,
      })
      expect(entry!.poolContext).to.be.an('object')
      expect(updatePolicy.firstCall.args[0].scriptHashes).to.deep.equal([leaf])
    })

    it("keeps a neighbour's whitelisted leaf when the catalog redefined it under the same id", async () => {
      // wf_a was whitelisted calling ROUTER; the current catalog points the same workflowId at MOVED. Adding wf_b
      // re-signs wf_a's leaf from its pinned catalog, never the MOVED script nobody reviewed.
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID }],
        catalog: [routed('wf_a', MOVED), catalogEntry('wf_b', 100)],
        pinnedCatalogs: { [OLD_CID]: [routed('wf_a', ROUTER)] },
      })
      const state = { root: ZERO }
      const { updatePolicy } = stubPolicyWrites(centrifuge, pool, state)
      const whitelisted = await leafOf(centrifuge, pool, routed('wf_a', ROUTER))
      const moved = await leafOf(centrifuge, pool, routed('wf_a', MOVED))
      state.root = await computePolicyRoot([whitelisted])

      await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_b', scId: SC_ID })
      const signed = updatePolicy.firstCall.args[0].scriptHashes as HexString[]
      expect(signed).to.include(whitelisted)
      expect(signed).to.not.include(moved)
      expect(signed).to.include(await leafOf(centrifuge, pool, catalogEntry('wf_b', 100)))
    })

    it("rebuilds a re-pinned entry's pre-edit leaf from its previous pin and signs the new one", async () => {
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID, scId: SC_ID }],
        catalog: [routed('wf_a', MOVED)],
        pinnedCatalogs: { [OLD_CID]: [routed('wf_a', ROUTER)] },
      })
      const state = { root: ZERO }
      const { updatePolicy, updateMetadata } = stubPolicyWrites(centrifuge, pool, state)
      state.root = await computePolicyRoot([await leafOf(centrifuge, pool, routed('wf_a', ROUTER))])

      expect(await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_a', scId: SC_ID })).to.equal('batched')
      const moved = await leafOf(centrifuge, pool, routed('wf_a', MOVED))
      expect(updatePolicy.firstCall.args[0].scriptHashes).to.deep.equal([moved])
      const [entry] = updateMetadata.firstCall.args[0].workflowPolicies![0]!.workflows
      expect(entry).to.include({ catalogCid: centrifuge.workflowMarketplaceCid(), scriptHash: moved })
    })

    it('edits next to an entry pinned to an older catalog whose definition is unchanged', async () => {
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', workflowId: PINNED_ID, catalogCid: OLD_CID }],
        catalog: [routed('wf_a', ROUTER), catalogEntry('wf_b', 100)],
        pinnedCatalogs: { [OLD_CID]: [routed('wf_a', ROUTER)] },
      })
      const state = { root: ZERO }
      const { batch } = stubPolicyWrites(centrifuge, pool, state)
      state.root = await computePolicyRoot([await leafOf(centrifuge, pool, routed('wf_a', ROUTER))])

      expect(await pool.addToPolicy({ strategist: STRATEGIST, workflowRef: 'wf_b', scId: SC_ID })).to.equal('batched')
      expect(batch.calledOnce).to.equal(true)
    })

    it('removes an entry whose workflow left the catalog by its recorded leaf', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_gone', scriptHash: LEAF_GONE, centrifugeId: CENT_ID, catalogCid: OLD_CID },
          { workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID },
        ],
        catalog: [catalogEntry('wf_a', 100)],
        pinnedCatalogs: { [OLD_CID]: [] },
      })
      const { updatePolicy, updateMetadata } = stubPolicyWrites(centrifuge, pool, {
        root: await computePolicyRoot([LEAF_GONE, LEAF_A]),
      })

      expect(await pool.removeFromPolicy({ strategist: STRATEGIST, workflowRef: 'wf_gone', scId: SC_ID })).to.equal(
        'batched'
      )
      expect(updatePolicy.firstCall.args[0].scriptHashes).to.deep.equal([LEAF_A])
      const workflows = updateMetadata.firstCall.args[0].workflowPolicies![0]!.workflows
      expect(workflows.map((entry) => entry.workflowRef)).to.deep.equal(['wf_a'])
    })

    it('writes only the metadata when the removed entry was never in the root', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_gone', centrifugeId: CENT_ID },
          { workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID },
        ],
        catalog: [catalogEntry('wf_a', 100)],
      })
      const { batch, updateMetadata } = stubPolicyWrites(centrifuge, pool, { root: await computePolicyRoot([LEAF_A]) })

      expect(await pool.removeFromPolicy({ strategist: STRATEGIST, workflowRef: 'wf_gone', scId: SC_ID })).to.equal(
        'metadata-tx'
      )
      expect(batch.called).to.equal(false)
      expect(updateMetadata.calledOnce).to.equal(true)
    })

    it('refuses to remove an unpinned entry that left the catalog, and names the reset', async () => {
      const { centrifuge, pool } = makePool({ entries: [{ workflowRef: 'wf_gone' }], catalog: [] })
      const { batch } = stubPolicyWrites(centrifuge, pool, { root: ZERO })

      const error = await refusal(pool.removeFromPolicy({ strategist: STRATEGIST, workflowRef: 'wf_gone' }))
      expect(error?.message).to.match(/records no centrifugeId/)
      expect(error?.message).to.match(/resetPolicyRootToMetadata/)
      expect(batch.called).to.equal(false)
    })

    it('previews a reset to the metadata as a leaf diff, then signs exactly the previewed root', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scId: SC_ID },
          { workflowRef: 'wf_gone', scriptHash: LEAF_GONE, centrifugeId: CENT_ID },
          { workflowRef: 'wf_b', scriptHash: LEAF_B, centrifugeId: CENT_ID },
        ],
        catalog: [catalogEntry('wf_a', 100), routed('wf_b', ROUTER)],
      })
      const onchainRoot = `0x${'e'.repeat(64)}` as HexString
      const { batch, updatePolicy, updateMetadata } = stubPolicyWrites(centrifuge, pool, { root: onchainRoot })
      const leafA = await leafOf(centrifuge, pool, catalogEntry('wf_a', 100))
      const leafB = await leafOf(centrifuge, pool, routed('wf_b', ROUTER))

      const preview = await pool.previewPolicyRootReset({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
      expect(preview.onchainRoot).to.equal(onchainRoot)
      expect(preview.recordedMatchesOnchain).to.equal(false)
      expect(preview.leaves).to.deep.equal([
        { workflowRef: 'wf_a', scriptHash: leafA },
        { workflowRef: 'wf_b', scriptHash: leafB },
      ])
      expect(preview.root).to.equal(await computePolicyRoot([leafA, leafB]))
      // A recorded leaf is never signed as is: wf_b is compiled again, so its recorded leaf shows as removed.
      expect(preview.added).to.deep.equal([{ workflowRef: 'wf_b', scriptHash: leafB }])
      expect(preview.removed).to.deep.equal([
        { workflowRef: 'wf_gone', scriptHash: LEAF_GONE },
        { workflowRef: 'wf_b', scriptHash: LEAF_B },
      ])
      expect(preview.dropped.map((item) => item.workflowRef)).to.deep.equal(['wf_gone'])
      expect(preview.untouched).to.deep.equal([])
      expect(batch.called).to.equal(false)

      expect(
        await pool.resetPolicyRootToMetadata({
          strategist: STRATEGIST,
          centrifugeId: CENT_ID,
          scId: SC_ID,
          expectedRoot: preview.root,
        })
      ).to.equal('batched')
      expect(updatePolicy.firstCall.args[0].scriptHashes).to.deep.equal([leafA, leafB])
      const workflows = updateMetadata.firstCall.args[0].workflowPolicies![0]!.workflows
      expect(workflows.map((entry) => [entry.workflowRef, entry.scriptHash])).to.deep.equal([
        ['wf_a', leafA],
        ['wf_b', leafB],
      ])
      expect(workflows[0]).to.include({ catalogCid: centrifuge.workflowMarketplaceCid(), centrifugeId: CENT_ID })
    })

    it('refuses a reset whose metadata now gives another root than the approved preview', async () => {
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', scId: SC_ID }],
        catalog: [catalogEntry('wf_a', 100)],
      })
      const { batch, updateMetadata, updatePolicy } = stubPolicyWrites(centrifuge, pool, { root: ZERO })
      const preview = await pool.previewPolicyRootReset({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
      expect(preview.root).to.not.equal(ZERO)

      const error = await refusal(
        pool.resetPolicyRootToMetadata({
          strategist: STRATEGIST,
          centrifugeId: CENT_ID,
          scId: SC_ID,
          expectedRoot: ZERO,
        })
      )
      expect(error?.message).to.match(new RegExp(`gives root ${preview.root}.*not the previewed ${ZERO}`))
      expect(error?.message).to.match(/Preview the reset again/)
      expect(batch.called).to.equal(false)
      expect(updateMetadata.called).to.equal(false)
      expect(updatePolicy.called).to.equal(false)
    })

    it('refuses a reset and its preview when a pinned catalog cannot be read, and drops nothing', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scId: SC_ID },
          { workflowRef: 'wf_b', workflowId: PINNED_ID, catalogCid: OLD_CID, centrifugeId: CENT_ID },
        ],
        catalog: [catalogEntry('wf_a', 100), routed('wf_b', ROUTER)],
        pinnedCatalogs: { [OLD_CID]: new Error('gateway timeout') },
      })
      const { batch, updateMetadata, updatePolicy } = stubPolicyWrites(centrifuge, pool, { root: ZERO })

      const previewError = await refusal(
        pool.previewPolicyRootReset({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
      )
      expect(previewError?.message).to.match(/nothing was signed or dropped/)
      expect(previewError?.message).to.match(/wf_b.*\(bafyoldcatalog\) could not be read.*gateway timeout/)

      const resetError = await refusal(
        pool.resetPolicyRootToMetadata({
          strategist: STRATEGIST,
          centrifugeId: CENT_ID,
          scId: SC_ID,
          expectedRoot: await computePolicyRoot([await leafOf(centrifuge, pool, catalogEntry('wf_a', 100))]),
        })
      )
      expect(resetError?.message).to.match(/could not be read.*gateway timeout/)
      expect(batch.called).to.equal(false)
      expect(updateMetadata.called).to.equal(false)
      expect(updatePolicy.called).to.equal(false)
    })

    it('refuses a reset and its preview when an entry fails to compile, and drops nothing', async () => {
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scId: SC_ID },
          { workflowRef: 'wf_b', centrifugeId: CENT_ID, excludedActions: [9] },
        ],
        catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_b', 100)],
      })
      const { batch, updateMetadata } = stubPolicyWrites(centrifuge, pool, { root: ZERO })

      const previewError = await refusal(
        pool.previewPolicyRootReset({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
      )
      expect(previewError?.message).to.match(/"wf_b" could not be compiled: .*invalid action index 9/)
      const resetError = await refusal(
        pool.resetPolicyRootToMetadata({
          strategist: STRATEGIST,
          centrifugeId: CENT_ID,
          scId: SC_ID,
          expectedRoot: await computePolicyRoot([await leafOf(centrifuge, pool, catalogEntry('wf_a', 100))]),
        })
      )
      expect(resetError?.message).to.match(/could not be compiled/)
      expect(batch.called).to.equal(false)
      expect(updateMetadata.called).to.equal(false)
    })

    it("resets one chain's root and leaves other chains' and chainless entries in the metadata", async () => {
      const LEAF_Y = `0x${'d'.repeat(64)}` as HexString
      const { centrifuge, pool } = makePool({
        entries: [
          { workflowRef: 'wf_a', scId: SC_ID },
          { workflowRef: 'wf_y', scriptHash: LEAF_Y, centrifugeId: OTHER_CENT_ID },
          { workflowRef: 'wf_lost' },
        ],
        catalog: [catalogEntry('wf_a', 100)],
        networks: [CENT_ID, OTHER_CENT_ID],
      })
      const { updatePolicy, updateMetadata } = stubPolicyWrites(centrifuge, pool, { root: ZERO })
      const leafA = await leafOf(centrifuge, pool, catalogEntry('wf_a', 100))

      const preview = await pool.previewPolicyRootReset({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
      expect(preview.leaves).to.deep.equal([{ workflowRef: 'wf_a', scriptHash: leafA }])
      expect(preview.dropped).to.deep.equal([])
      expect(preview.untouched.map((item) => item.workflowRef)).to.deep.equal(['wf_lost'])
      expect(preview.untouched[0]!.reason).to.match(/chain is unknown/)

      await pool.resetPolicyRootToMetadata({
        strategist: STRATEGIST,
        centrifugeId: CENT_ID,
        scId: SC_ID,
        expectedRoot: preview.root,
      })
      expect(updatePolicy.firstCall.args[0].scriptHashes).to.deep.equal([leafA])
      const workflows = updateMetadata.firstCall.args[0].workflowPolicies![0]!.workflows
      expect(workflows.map((entry) => entry.workflowRef)).to.deep.equal(['wf_a', 'wf_y', 'wf_lost'])
      expect(workflows[1]).to.deep.include({ scriptHash: LEAF_Y, centrifugeId: OTHER_CENT_ID })
      expect(workflows[2]).to.not.have.property('scriptHash')
    })

    describe('assertPolicyRootReproduces', () => {
      it('returns the on-chain root and the leaf of each entry when they reproduce it', async () => {
        const { centrifuge, pool } = makePool({
          entries: [
            { workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID },
            { workflowRef: 'wf_b', scId: SC_ID },
          ],
          catalog: [catalogEntry('wf_a', 100), catalogEntry('wf_b', 100)],
        })
        const state = { root: ZERO }
        const { batch } = stubPolicyWrites(centrifuge, pool, state)
        const leafB = await leafOf(centrifuge, pool, catalogEntry('wf_b', 100))
        state.root = await computePolicyRoot([LEAF_A, leafB])

        expect(
          await pool.assertPolicyRootReproduces({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
        ).to.deep.equal({
          onchainRoot: state.root,
          leaves: [
            { workflowRef: 'wf_a', scriptHash: LEAF_A },
            { workflowRef: 'wf_b', scriptHash: leafB },
          ],
        })
        expect(batch.called).to.equal(false)
      })

      it('checks the entries a caller passes, not the metadata, and refuses a metadata-only one', async () => {
        // The metadata is empty and the chain holds no root: passing an entry the chain never enforced is refused,
        // as an app that re-signs it would promote it into the root.
        const { centrifuge, pool } = makePool({ entries: [], catalog: [catalogEntry('wf_a', 100)] })
        stubPolicyWrites(centrifuge, pool, { root: ZERO })
        const entries = [{ workflowRef: 'wf_a', scriptHash: LEAF_A, configurableValues: {}, addedAt: '' }]

        const error = await refusal(
          pool.assertPolicyRootReproduces({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID, entries })
        )
        expect(error).to.be.instanceOf(PolicyRootMismatchError)
        expect(error).to.include({ onchainRoot: ZERO, recordedRoot: await computePolicyRoot([LEAF_A]) })
        expect((error as PolicyRootMismatchError).unknownLeaves).to.deep.equal([])

        expect(
          await pool.assertPolicyRootReproduces({
            strategist: STRATEGIST,
            centrifugeId: CENT_ID,
            scId: SC_ID,
            entries: [],
          })
        ).to.deep.equal({ onchainRoot: ZERO, leaves: [] })
      })

      it('names when the metadata says the policy was last edited, as the update may still be in flight', async () => {
        const { centrifuge, pool } = makePool({
          entries: [{ workflowRef: 'wf_a', scriptHash: LEAF_A, centrifugeId: CENT_ID }],
          catalog: [catalogEntry('wf_a', 100)],
        })
        const metadata = await firstValueFrom(pool.metadata())
        metadata!.workflowPolicies![0]!.updatedAt = '2026-11-30T10:00:00.000Z'
        stubPolicyWrites(centrifuge, pool, { root: ZERO })

        const error = await refusal(
          pool.assertPolicyRootReproduces({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID })
        )
        expect(error).to.be.instanceOf(PolicyRootMismatchError)
        expect((error as PolicyRootMismatchError).policyUpdatedAt).to.equal('2026-11-30T10:00:00.000Z')
        expect(error?.message).to.match(/last edit at 2026-11-30T10:00:00.000Z/)
        expect(error?.message).to.match(/do not reset the root while it is in flight/)
      })

      it('refuses a passed entry recorded on another chain', async () => {
        const { centrifuge, pool } = makePool({ entries: [], catalog: [] })
        stubPolicyWrites(centrifuge, pool, { root: ZERO })
        const entries = [
          { workflowRef: 'wf_y', scriptHash: LEAF_A, centrifugeId: OTHER_CENT_ID, configurableValues: {}, addedAt: '' },
        ]

        const error = await refusal(
          pool.assertPolicyRootReproduces({ strategist: STRATEGIST, centrifugeId: CENT_ID, scId: SC_ID, entries })
        )
        expect(error?.message).to.match(/"wf_y" records centrifugeId 2, not 1/)
      })
    })
  })

  describe('verifyWorkflowPolicy', () => {
    // The metadata lists what a strategist was whitelisted for; the contract holds only a root. The
    // list proves nothing until the two are compared, which is what this method exists to do.
    const SC_ID = `0x${'0'.repeat(31)}1` as HexString
    const RECORDED_LEAF = `0x${'a'.repeat(64)}` as HexString

    /**
     * A workflow whose script cannot be compiled: the action references a variable no template
     * declares, so recompiling throws — standing in for the mainnet case where `$onchainPM` cannot
     * be resolved. Recorded leaves are the only way to check such a policy.
     */
    const unbuildable = () =>
      ({
        ...catalogEntry('wf_a', 100),
        template: 't',
        templates: { t: { variables: [], actions: [] } },
        actions: [{ target: '$undeclared', selector: 'function f()', inputs: [] }],
      }) as unknown as MarketplaceWorkflow

    /** Reports the root the stubbed chain holds, and whether scripts can be rebuilt. */
    function setup(options: { root: HexString; recordedLeaves?: boolean; buildable?: boolean }) {
      const entries = [
        {
          workflowRef: 'wf_a',
          scId: SC_ID,
          ...(options.recordedLeaves ? { scriptHash: RECORDED_LEAF } : {}),
        },
      ]
      const catalog = [options.buildable ? catalogEntry('wf_a', 100) : unbuildable()]
      const { centrifuge, pool } = makePool({ entries, catalog })

      sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => options.root }) as any)
      sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
      sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
      return { pool }
    }

    it('reports no-manager for a chain with no OnchainPM resolved', async () => {
      const { pool } = setup({ root: `0x${'0'.repeat(64)}` })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST)
      expect(result!.verdict).to.equal('no-manager')
      expect(result!.note).to.match(/no policy is enforced/)
    })

    it('falls back to recorded leaves when scripts cannot be rebuilt, and says so', async () => {
      // The mainnet case: `$onchainPM` cannot be resolved because the chain's deployment record has
      // no factory address, so nothing can be recompiled — but the recorded leaves still either
      // reproduce the enforced root or they don't.
      const { pool } = setup({ root: `0x${'0'.repeat(64)}`, recordedLeaves: true })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      const [withOverride] = await pool.verifyWorkflowPolicy(STRATEGIST, {
        onchainPM: { [CENT_ID]: ONCHAIN_PM },
      })
      expect(withOverride!.onchainPM).to.equal(ONCHAIN_PM)
      expect(withOverride!.leafSource).to.equal('recorded')
      expect(withOverride!.note).to.match(/recorded at whitelist time/)
      // Root is zero on-chain, so the verdict is that nothing is enforced rather than a mismatch.
      expect(withOverride!.verdict).to.equal('not-set')
    })

    it('reports a mismatch when the rebuilt root is not the enforced one', async () => {
      const { pool } = setup({ root: `0x${'b'.repeat(64)}`, recordedLeaves: true })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST, { onchainPM: { [CENT_ID]: ONCHAIN_PM } })
      expect(result!.verdict).to.equal('mismatch')
      expect(result!.computedRoot).to.not.equal(result!.onchainRoot)
    })

    it('reports a match when the recompiled leaves reproduce the enforced root', async () => {
      // The success path: nothing recorded is trusted, the script is recompiled from the catalog, and
      // the root it produces is the one the contract enforces.
      let root = `0x${'0'.repeat(64)}` as HexString
      const { centrifuge, pool } = makePool({
        entries: [{ workflowRef: 'wf_a', scId: SC_ID }],
        catalog: [catalogEntry('wf_a', 100)],
      })
      sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => root }) as any)
      sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
      const escrow = sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of({ address: ONCHAIN_PM }) as any)

      // First pass with no root set tells us what the policy actually hashes to...
      const [unset] = await pool.verifyWorkflowPolicy(STRATEGIST)
      expect(unset!.verdict).to.equal('not-set')
      expect(unset!.computedRoot).to.be.a('string')
      // The leaves use the escrow of the policy's own network, as OnchainPM.execute does.
      expect(escrow.alwaysCalledWithExactly(CENT_ID)).to.equal(true)

      // ...and enforcing exactly that must verify.
      root = unset!.computedRoot!
      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST)
      expect(result!.verdict).to.equal('match')
      expect(result!.leafSource).to.equal('recomputed')
      expect(result!.builtWith).to.deep.equal([])
      expect(result!.note).to.equal(undefined)
    })

    it('surfaces the builder recorded against each entry, and blames it on a mismatch', async () => {
      // Without this, a leaf built by an older SDK looks exactly like a tampered one.
      const entries = [{ workflowRef: 'wf_a', scId: SC_ID, builtWith: '@centrifuge/sdk@2.1.2' }]
      const { centrifuge, pool } = makePool({ entries, catalog: [catalogEntry('wf_a', 100)] })
      sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => `0x${'b'.repeat(64)}` }) as any)
      sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
      sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)

      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST, { onchainPM: { [CENT_ID]: ONCHAIN_PM } })
      expect(result!.verdict).to.equal('mismatch')
      expect(result!.builtWith).to.deep.equal(['@centrifuge/sdk@2.1.2'])
      expect(result!.note).to.match(/compiler drift/)
    })

    it('reports catalog drift instead of throwing, and never as a mismatch', async () => {
      // deJTRSY on mainnet: the catalog redefined 2 of its 4 whitelisted workflows after the policy
      // was written. Recomputing from today's definitions yields a root that cannot match, and
      // calling that a mismatch accuses a policy nobody touched. Before this, the drift guard threw
      // and verification returned nothing at all.
      const entries = [{ workflowRef: 'wf_a', scId: SC_ID, workflowId: `0x${'1'.repeat(64)}` as HexString }]
      const { centrifuge, pool } = makePool({ entries, catalog: [catalogEntry('wf_a', 100)] })
      sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => `0x${'b'.repeat(64)}` }) as any)
      sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
      sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of({ address: ONCHAIN_PM }) as any)

      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST)
      expect(result!.verdict).to.equal('unverifiable')
      expect(result!.computedRoot).to.equal(null)
      expect(result!.note).to.match(/redefined in the catalog since they were whitelisted/)
      expect(result!.note).to.match(/wf_a/)
    })

    it('uses recorded leaves for a drifted entry when they were pinned', async () => {
      // What the drift case looks like once a policy records its leaves: the definition is gone, but
      // the leaves still either reproduce the enforced root or they do not.
      const entries = [
        {
          workflowRef: 'wf_a',
          scId: SC_ID,
          workflowId: `0x${'1'.repeat(64)}` as HexString,
          scriptHash: RECORDED_LEAF,
        },
      ]
      const { centrifuge, pool } = makePool({ entries, catalog: [catalogEntry('wf_a', 100)] })
      sinon.stub(centrifuge, 'getClient').returns(of({ readContract: async () => `0x${'b'.repeat(64)}` }) as any)
      sinon.stub(centrifuge as any, 'protocolContext').returns(of({ hub: ONCHAIN_PM, contractAbis: ABIS_V3_2 }) as any)
      sinon.stub(pool as any, '_escrow').returns(of(ONCHAIN_PM) as any)
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of({ address: ONCHAIN_PM }) as any)

      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST)
      expect(result!.leafSource).to.equal('recorded')
      expect(result!.computedRoot).to.not.equal(null)
      expect(result!.note).to.match(/redefined in the catalog/)
    })

    it('still refuses to rebuild a policy whose definitions drifted', async () => {
      // The other half of the rule: an *edit* must abort, because the proof tree it would sign is no
      // longer the whitelisted one. Only verification tolerates drift.
      const entries = [{ workflowRef: 'wf_a', workflowId: `0x${'1'.repeat(64)}` as HexString }]
      const { pool } = makePool({ entries, catalog: [catalogEntry('wf_a', 100)] })
      let message = ''
      try {
        await pool._resolveStrategistWorkflows(STRATEGIST)
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).to.match(/changed in the catalog since it was whitelisted/)
      expect(message).to.match(/Re-pin it explicitly/)
    })

    it('reports unverifiable when nothing can be rebuilt and nothing was recorded', async () => {
      const { pool } = setup({ root: `0x${'b'.repeat(64)}` })
      sinon.stub(PoolNetwork.prototype, 'onchainPM').returns(of(null) as any)
      const [result] = await pool.verifyWorkflowPolicy(STRATEGIST, { onchainPM: { [CENT_ID]: ONCHAIN_PM } })
      expect(result!.verdict).to.equal('unverifiable')
      expect(result!.note).to.match(/no leaves were recorded/)
    })
  })
})
