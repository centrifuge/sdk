import { ABIS_V3_2, ProtocolVersionResolutionError, UnsupportedForProtocolVersionError } from '@centrifuge/protocol'
import { expect } from 'chai'
import { of, throwError } from 'rxjs'
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, zeroAddress, type Abi } from 'viem'
import type { Centrifuge } from '../Centrifuge.js'
import type { HexString } from '../types/index.js'
import { AssetId, PoolId, ShareClassId, type CentrifugeId } from '../utils/types.js'
import type { GuardRow } from './MigrationGuards.js'
import { deriveMigrationGuards } from './migrationGuardsRead.js'
import type { MigrationPlan } from './MigrationPlan.js'
import type { Pool } from './Pool.js'

const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as HexString
const HUB = 1 as CentrifugeId
const SPOKE = 2 as CentrifugeId
const POOL = PoolId.from(HUB, 7)
const OTHER_POOL = PoolId.from(HUB, 9)
const sc1 = ShareClassId.from(POOL, 1)
const sc2 = ShareClassId.from(POOL, 2)
const TOKEN = addr(0x70)
const VAULT = addr(0xd1)
const TOKEN_2 = addr(0x72)
const VAULT_2 = addr(0xd2)
const USDC = addr(0xa1)
const OPERATOR = addr(0x0e)

/** Every chain has its own stack, so a read aimed at another chain's contract answers nothing. */
const stackOf = (cid: CentrifugeId) => {
  const at = (n: number) => addr(cid * 0x10000 + n)
  return {
    spoke: at(1),
    gateway: at(2),
    holdings: at(3),
    hubRegistry: at(4),
    balanceSheet: at(5),
    syncManager: at(6),
    vaultRegistry: at(7),
    poolEscrowFactory: at(8),
    shareClassManager: at(9),
    asyncRequestManager: at(10),
    batchRequestManager: at(11),
  }
}
const registryOf = (cid: CentrifugeId) => addr(cid * 0x10000 + 0x33)
const isRegistry = (address: HexString) => address === registryOf(HUB) || address === registryOf(SPOKE)

/** The three calls the registry row guards, each at the phases its entry is signed in. */
const CALLS = [
  { name: 'relayFreeze', hubPhase: 1, spokePhase: 1, v32Linked: true },
  { name: 'relayOffboard', hubPhase: 1, spokePhase: 2, v32Linked: false },
  { name: 'relayOnboardSpoke', hubPhase: 2, spokePhase: 3, v32Linked: false },
] as const
const [FREEZE, OFFBOARD, ONBOARD] = CALLS

type World = {
  call: { name: string; hubPhase: number; spokePhase: number; v32Linked: boolean }
  tokenHolder: bigint
  vaultHolder: bigint
  /** Function names whose reads fail; `v33:` prefixes the SpokeRegistry's `vaultDetails`. */
  failing: string[]
  indexedVaults: HexString[]
  linkedOnChain: boolean
  /** What resolving the v3.3 context answers: the chain's registry, none, or an error. */
  registry: 'own' | 'none' | Error
  indexerAnswer: 'rows' | 'down' | 'notAList'
  registryDown: boolean
  classes: number
  /** The spoke's v3.2 Spoke lists no share token. */
  tokenless: boolean
  /** Vaults the v3.2 vault registry does not know. */
  unknownVaults: HexString[]
  /** Holders by address, over `tokenHolder` and `vaultHolder`. */
  holders: Record<string, bigint>
}

const world = (over: Partial<World> = {}): World => ({
  call: FREEZE,
  tokenHolder: 0n,
  vaultHolder: 0n,
  failing: [],
  indexedVaults: [VAULT],
  linkedOnChain: true,
  registry: 'own',
  indexerAnswer: 'rows',
  registryDown: false,
  classes: 1,
  tokenless: false,
  unknownVaults: [],
  holders: {},
  ...over,
})

function reverted(errorName: string) {
  const abi = Object.values(ABIS_V3_2)
    .flatMap((items) => items as Abi)
    .filter((item) => item.type === 'error' && item.name === errorName && item.inputs.length === 0)
    .slice(0, 1)
  const data = encodeErrorResult({ abi, errorName })
  return new BaseError('reverted', { cause: new ContractFunctionRevertedError({ abi, data, functionName: 'x' }) })
}

type Contract = { address: HexString; functionName: string; args?: readonly unknown[] }

function answer(w: World, cid: CentrifugeId, { address, functionName, args = [] }: Contract): unknown {
  const isV33 = isRegistry(address)
  if (w.failing.includes(isV33 && functionName === 'vaultDetails' ? 'v33:vaultDetails' : functionName))
    throw new Error('rpc down at https://rpc.example/secret')
  const stack = stackOf(cid)
  const on = (contract: HexString) => {
    if (address !== contract) throw new Error(`${functionName} sent to another chain's contract`)
  }
  switch (functionName) {
    case 'hubPhase':
      return w.call.hubPhase
    case 'spokePhase':
      return w.call.spokePhase
    case 'locked':
      return false
    case 'operator':
      return OPERATOR
    case 'armedSpokes':
      return [SPOKE]
    case 'frozenGeneration':
    case 'freezeGeneration':
      return 1
    case 'poolAdaptersInstalled':
      return true
    case 'shareClassCount':
      on(stackOf(HUB).shareClassManager)
      if (cid !== HUB) throw new Error('the class count is the hub chain record')
      return w.classes
    case 'shareToken':
      on(stack.spoke)
      if (w.tokenless) throw reverted('ShareTokenDoesNotExist')
      return args[1] === sc2.raw ? TOKEN_2 : TOKEN
    case 'idToAsset':
      on(stack.spoke)
      if (args[0] === AssetId.from(cid, 1).raw) return [USDC, 0n]
      throw reverted('UnknownAsset')
    case 'vault':
      on(stack.vaultRegistry)
      return w.linkedOnChain ? VAULT : zeroAddress
    case 'vaultDetails':
      if (isV33) {
        on(registryOf(cid))
        return { poolId: w.holders[args[0] as string] ?? w.vaultHolder, isLinked: false }
      }
      on(stack.vaultRegistry)
      if (w.unknownVaults.includes(args[0] as HexString)) throw reverted('UnknownVault')
      return { assetId: AssetId.from(cid, 1).raw, asset: USDC, tokenId: 0n, isLinked: w.call.v32Linked }
    case 'poolId':
      return POOL.raw
    case 'scId':
      return address === VAULT_2 ? sc2.raw : sc1.raw
    case 'tokenDetails':
      on(registryOf(cid))
      return [w.holders[args[0] as string] ?? w.tokenHolder, sc1.raw]
    default:
      throw new Error(`no answer for ${functionName}`)
  }
}

function harness(w: World) {
  const logReads: string[] = []
  const queries: string[] = []
  const blocks: Record<number, bigint> = { [HUB]: 100n, [SPOKE]: 200n }
  const registryReads: { cid: CentrifugeId; block: bigint | undefined }[] = []
  const client = (cid: CentrifugeId) => ({
    getBlockNumber: async () => blocks[cid],
    getLogs: async ({ address }: { address: HexString }) => {
      logReads.push(address)
      return []
    },
    request: async ({ method }: { method: string }) => {
      logReads.push(method)
      throw new Error(`unexpected ${method}`)
    },
    multicall: async ({
      contracts,
      allowFailure,
      blockNumber,
    }: {
      contracts: Contract[]
      allowFailure?: boolean
      blockNumber?: bigint
    }) => {
      if (w.registryDown && contracts.some((contract) => isRegistry(contract.address)))
        throw new Error('rpc down at https://rpc.example/secret')
      return contracts.map((contract) => {
        if (isRegistry(contract.address)) registryReads.push({ cid, block: blockNumber })
        if (allowFailure === false) return answer(w, cid, contract)
        try {
          return { status: 'success', result: answer(w, cid, contract) }
        } catch (error) {
          return { status: 'failure', error }
        }
      })
    },
  })
  const root = {
    config: { environment: 'testnet' },
    getClient: (cid: CentrifugeId) => of(client(cid)),
    protocolContext: (target: PoolId | { centrifugeId: CentrifugeId; protocolVersion?: string }) => {
      const cid = 'centrifugeId' in target ? (target.centrifugeId as CentrifugeId) : HUB
      if (!('protocolVersion' in target)) return of({ ...stackOf(cid), contractAbis: ABIS_V3_2 })
      if (w.registry instanceof Error) {
        const error = w.registry
        return throwError(() => error)
      }
      return of({ spokeRegistry: w.registry === 'own' ? registryOf(cid) : undefined })
    },
    _queryData: (name: string) => {
      throw new Error(`cached read of ${name}`)
    },
    _queryDataOnce: async (name: string) => {
      queries.push(name)
      if (w.indexerAnswer === 'down') throw new Error('indexer down at https://rpc.example/secret')
      if (w.indexerAnswer === 'notAList') return { items: [] }
      return [HUB, SPOKE].flatMap((cid) => w.indexedVaults.map((address) => ({ address, centrifugeId: String(cid) })))
    },
  } as unknown as Centrifuge
  const pool = { id: POOL, centrifugeId: HUB, migration: () => of(null) } as unknown as Pool
  return { root, pool, logReads, queries, registryReads }
}

const NOTHING = {
  vaults: [],
  assets: [],
  balanceSheetManagers: [],
  gatewayManagers: [],
  scIds: [],
  seedQueueScIds: [],
  registerVaults: [],
  configureVaults: [],
  assetPrices: [],
  ramps: [],
  rampConfigs: [],
  hookManagers: [],
}
const key = (vault: HexString, scId = sc1) => ({ scId: scId.raw, assetId: '1', vault })

type Sibling = { name: string; concerns: CentrifugeId; input: object }

function planOf(entries: Sibling[]): MigrationPlan {
  return {
    poolId: POOL,
    hubCentrifugeId: HUB,
    chains: [],
    entries: entries.map(({ name, concerns, input }) => ({
      label: name,
      operation: { name, args: { centrifugeId: concerns, input: { ...NOTHING, ...input } } },
      executeOn: HUB,
      concerns,
      destinations: concerns === HUB ? [] : [concerns],
      requiredHubPhase: 'armed',
      requiredSpokePhase: 'armed',
    })),
  } as unknown as MigrationPlan
}

/** Guards the first entry of a plan holding it and its `siblings`. */
async function guardRowsOf(w: World, concerns: CentrifugeId = SPOKE, input: object = {}, siblings: Sibling[] = []) {
  const run = harness(w)
  const plan = planOf([{ name: w.call.name, concerns, input }, ...siblings])
  const rows = await deriveMigrationGuards(run.root, run.pool, plan, 0)
  return { ...run, rows }
}

async function guard(w: World, concerns: CentrifugeId = SPOKE, input: object = {}, siblings: Sibling[] = []) {
  const run = await guardRowsOf(w, concerns, input, siblings)
  const registry = run.rows.filter((row) => row.guard === 'registry')
  expect(registry).to.have.length(1)
  return { ...run, row: registry[0] as GuardRow }
}

describe('migrationGuards: the v3.3 SpokeRegistry row', () => {
  const other = `is registered to pool ${OTHER_POOL.raw}`
  const relink = "until Root relinks that pool's class to another token"
  const drop = 'the registry cannot drop a vault entry, so Protocol'
  const both = [
    [TOKEN_2, OTHER_POOL.raw],
    [VAULT_2, OTHER_POOL.raw],
  ]

  for (const call of CALLS) {
    describe(call.name, () => {
      it('passes when nobody holds the share token and vault, naming the chain and block', async () => {
        const { row, registryReads } = await guard(world({ call }))
        expect(row).to.include({ ok: true, stale: false, centrifugeId: SPOKE, source: 'chain', block: 200n })
        expect(row.message).to.include('1 share token(s) and 1 vault(s) read')
        expect(registryReads.map((read) => [read.cid, read.block])).to.deep.equal([
          [SPOKE, 200n],
          [SPOKE, 200n],
        ])
      })

      it('passes when this pool holds them', async () => {
        const { row } = await guard(world({ call, tokenHolder: POOL.raw, vaultHolder: POOL.raw }))
        expect(row.ok).to.equal(true)
      })

      it('fails on a held share token, saying what clears it', async () => {
        const { row } = await guard(world({ call, tokenHolder: OTHER_POOL.raw }))
        expect(row).to.include({ ok: false, stale: false, block: 200n })
        expect(row.message).to.include(
          `SpokeRegistry, sc1 token ${TOKEN} ${other}: send no ${call.name} for this spoke ${relink}`
        )
        expect(row.message).to.not.include(drop).and.not.include('wait')
      })

      it('fails on a held vault, saying who has to decide', async () => {
        const { row } = await guard(world({ call, vaultHolder: OTHER_POOL.raw }))
        expect(row.ok).to.equal(false)
        expect(row.message).to.include(`vault ${VAULT} (sc1) ${other}: send no ${call.name} for this spoke; ${drop}`)
        expect(row.message).to.not.include(relink)
      })

      it('names both remedies when a token and a vault are held', async () => {
        const holders = { [TOKEN]: OTHER_POOL.raw, [VAULT]: OTHER_POOL.raw }
        const { row } = await guard(world({ call, holders }))
        expect(row.message).to.include(relink).and.include(drop)
      })

      it('fails on a failed registry read of either kind', async () => {
        for (const failing of ['tokenDetails', 'v33:vaultDetails']) {
          const { row } = await guard(world({ call, failing: [failing] }))
          expect(row.ok, failing).to.equal(false)
          expect(row.message).to.include('1 read(s) of cid 2').and.include(`send no ${call.name}`)
        }
      })

      it('finds a vault the indexer does not name through the v3.2 slot it is linked in', async () => {
        const { row } = await guard(world({ call, indexedVaults: [], vaultHolder: OTHER_POOL.raw }))
        expect(row.message).to.include(`vault ${VAULT} (sc1) ${other}`)
      })
    })
  }

  it('reads only the vault rows from the indexer, fresh, once per class', async () => {
    const { queries } = await guard(world({ classes: 2 }))
    expect(queries).to.deep.equal(['allVaults', 'allVaults'])
  })

  it('says a failed read remains beside a holder', async () => {
    const { row } = await guard(world({ tokenHolder: OTHER_POOL.raw, failing: ['v33:vaultDetails'] }))
    expect(row.message).to.include(other).and.include("1 read(s) of cid 2's v3.3 SpokeRegistry failed as well")
  })

  it('names the second class and vault when only those are held by another pool', async () => {
    const holders = Object.fromEntries(both)
    const { row } = await guard(world({ classes: 2, indexedVaults: [VAULT, VAULT_2], holders }))
    expect(row.message).to.include(`sc2 token ${TOKEN_2} ${other}, vault ${VAULT_2} (sc2) ${other}:`)
    expect(row.message).to.not.include(TOKEN).and.not.include(VAULT)
  })

  it('says the vault list rests on the candidates and the linked slots while no entry of the spoke names one', async () => {
    const rests = "the vault list rests on the indexer's candidates and the v3.2 linked slots"
    for (const call of CALLS) {
      const { row } = await guard(world({ call }))
      expect(row.message, call.name).to.include(rests)
    }
    const named = await guard(world({ call: OFFBOARD }), SPOKE, { vaults: [key(VAULT)] })
    expect(named.row.message).to.not.include('rests on')
    const bySibling = await guard(world(), SPOKE, {}, [
      { name: 'relayOffboard', concerns: SPOKE, input: { vaults: [key(VAULT)] } },
    ])
    expect(bySibling.row.message).to.not.include('rests on')
  })

  describe("the entry's own vaults and classes", () => {
    const held = { [VAULT_2]: OTHER_POOL.raw }
    const unlisted = { indexedVaults: [], linkedOnChain: false }
    const entries: [string, World['call'], object][] = [
      ['registerVaults', ONBOARD, { registerVaults: [key(VAULT_2)] }],
      ['configureVaults', ONBOARD, { configureVaults: [key(VAULT_2)] }],
      ['offboard vaults', OFFBOARD, { vaults: [key(VAULT_2)] }],
    ]
    for (const [what, call, input] of entries) {
      for (const indexedVaults of [[], [VAULT]]) {
        it(`reads a vault named in ${what} with ${indexedVaults.length} indexer rows`, async () => {
          const { row } = await guard(world({ call, ...unlisted, indexedVaults, holders: held }), SPOKE, input)
          expect(row.ok).to.equal(false)
          expect(row.message).to.include(`vault ${VAULT_2} (sc2) ${other}`)
        })
      }

      it(`fails on a vault named in ${what} that the v3.2 registry does not know`, async () => {
        const { row } = await guard(world({ call, unknownVaults: [VAULT_2] }), SPOKE, input)
        expect(row.ok).to.equal(false)
        expect(row.message)
          .to.include(`the plan names vault ${VAULT_2} for this spoke, not listed on cid 2`)
          .and.include(`send no ${call.name}`)
      })
    }

    const classFields: [string, World['call']][] = [
      ['scIds', OFFBOARD],
      ['scIds', ONBOARD],
      ['seedQueueScIds', ONBOARD],
    ]
    for (const [field, call] of classFields) {
      it(`fails on a class named in ${call.name} ${field} that lists no share token`, async () => {
        const w = world({ call, tokenless: true, ...unlisted })
        const { row } = await guard(w, SPOKE, { [field]: [sc1.raw] })
        expect(row.ok).to.equal(false)
        expect(row.message).to.include('the plan names class sc1 for this spoke, not listed on cid 2')
      })
    }

    const stranger = addr(0xd3)

    it('marks the row stale when an unlisted name is the only cause', async () => {
      const input = { vaults: [key(stranger)] }
      const { row } = await guard(world({ call: OFFBOARD, unknownVaults: [stranger] }), SPOKE, input)
      expect(row).to.include({ ok: false, stale: true })
      expect(row.message).to.include('plan again')
    })

    it('names a held vault and an unlisted one together, and is not stale', async () => {
      const input = { vaults: [key(VAULT_2), key(stranger)] }
      const w = world({ call: OFFBOARD, unknownVaults: [stranger], holders: held })
      const { row } = await guard(w, SPOKE, input)
      expect(row).to.include({ ok: false, stale: false })
      expect(row.message)
        .to.include(`vault ${VAULT_2} (sc2) ${other}`)
        .and.include(`the plan names vault ${stranger} for this spoke, not listed on cid 2`)
    })

    it('is not stale when a read failed beside an unlisted name', async () => {
      const w = world({ call: OFFBOARD, unknownVaults: [stranger], failing: ['tokenDetails'] })
      const { row } = await guard(w, SPOKE, { vaults: [key(stranger)] })
      expect(row).to.include({ ok: false, stale: false })
      expect(row.message).to.include(`vault ${stranger}`).and.include("1 read(s) of cid 2's v3.3 SpokeRegistry failed")
    })

    it('matches an entry address whatever its case', async () => {
      const upper = `0x${VAULT.slice(2).toUpperCase()}` as HexString
      const { row } = await guard(world({ call: OFFBOARD }), SPOKE, { vaults: [key(upper)] })
      expect(row.ok, row.message).to.equal(true)
      expect(row.message).to.include('1 vault(s) read')
    })

    const offboard = { scIds: [sc1.raw, sc2.raw] }
    const onboard = { scIds: [sc1.raw, sc2.raw], seedQueueScIds: [sc1.raw, sc2.raw] }
    const legitimate: [string, World['call'], object][] = [
      ['an offboard slice', OFFBOARD, { ...offboard, vaults: [key(VAULT)], finalize: false }],
      ['an offboard finalize slice', OFFBOARD, { ...offboard, finalize: true }],
      ['a registering onboard slice', ONBOARD, { ...onboard, registerVaults: [key(VAULT), key(VAULT_2, sc2)] }],
      ['a configuring onboard slice', ONBOARD, { configureVaults: [key(VAULT_2, sc2)], finalize: false }],
      ['an onboard finalize slice', ONBOARD, { finalize: true }],
    ]
    for (const [what, call, input] of legitimate) {
      it(`passes ${what}`, async () => {
        const w = world({ call, classes: 2, holders: { [VAULT]: POOL.raw } })
        const { row } = await guard(w, SPOKE, input)
        expect(row.ok, row.message).to.equal(true)
      })
    }
  })

  describe("what the plan's other entries of the spoke name", () => {
    const hidden = { indexedVaults: [], linkedOnChain: false, holders: { [VAULT_2]: OTHER_POOL.raw } }
    const slice = (name: string, input: object, concerns: CentrifugeId = SPOKE) => ({ name, concerns, input })
    const siblings: [string, World['call'], Sibling][] = [
      ['a later offboard slice', OFFBOARD, slice('relayOffboard', { vaults: [key(VAULT_2)] })],
      ['a later onboard slice', ONBOARD, slice('relayOnboardSpoke', { registerVaults: [key(VAULT_2)] })],
      ['the offboard, from the freeze', FREEZE, slice('relayOffboard', { vaults: [key(VAULT_2)] })],
    ]
    for (const [what, call, sibling] of siblings) {
      it(`reads a vault named by ${what}`, async () => {
        const { row } = await guard(world({ call, ...hidden }), SPOKE, {}, [sibling])
        expect(row.ok).to.equal(false)
        expect(row.message).to.include(`vault ${VAULT_2} (sc2) ${other}`)
      })
    }

    it('reads a class named by a sibling entry', async () => {
      const w = world({ call: OFFBOARD, tokenless: true, indexedVaults: [], linkedOnChain: false })
      const { row } = await guard(w, SPOKE, {}, [slice('relayOnboardSpoke', { scIds: [sc1.raw] })])
      expect(row.message).to.include('the plan names class sc1 for this spoke, not listed on cid 2')
    })

    it("leaves another spoke's entries out", async () => {
      const w = world({ call: OFFBOARD, ...hidden })
      const { row } = await guard(w, SPOKE, {}, [slice('relayOffboard', { vaults: [key(VAULT_2)] }, HUB)])
      expect(row.ok, row.message).to.equal(true)
    })

    it('passes a plan holding the landed offboard entry and the onboard slices', async () => {
      const onboard = { scIds: [sc1.raw, sc2.raw], seedQueueScIds: [sc1.raw, sc2.raw] }
      const { row } = await guard(world({ call: ONBOARD, classes: 2 }), SPOKE, {}, [
        slice('relayOffboard', { scIds: [sc1.raw, sc2.raw], vaults: [key(VAULT)], finalize: true }),
        slice('relayOnboardSpoke', { ...onboard, registerVaults: [key(VAULT), key(VAULT_2, sc2)] }),
        slice('relayOnboardSpoke', { finalize: true }),
      ])
      expect(row.ok, row.message).to.equal(true)
    })
  })

  it("checks the hub chain's own spoke, and reads no log for it", async () => {
    const clear = await guard(world(), HUB)
    expect(clear.row).to.include({ ok: true, centrifugeId: HUB, block: 100n })
    const held = await guard(world({ tokenHolder: OTHER_POOL.raw }), HUB)
    expect(held.row.ok).to.equal(false)
    expect(held.logReads).to.deep.equal([])
  })

  it('reads no log for a remote spoke beyond the hub StepRelayed sweep the other rows run', async () => {
    const { logReads } = await guard(world())
    expect(logReads).to.have.length(1)
    expect(logReads[0]).to.not.equal(stackOf(SPOKE).gateway)
  })

  const unreadable: [string, string, Partial<World>][] = [
    ['the v3.3 context does not resolve', 'registry resolution', { registry: new Error('https://rpc.example/secret') }],
    ['the class count fails', 'classes', { failing: ['shareClassCount'] }],
    ['the share tokens fail', 'classes', { failing: ['shareToken'] }],
    ['the registered assets fail', 'vault list', { failing: ['idToAsset'] }],
    ['the linked slots fail', 'vault list', { failing: ['vault'] }],
    ['the indexer is down', 'vault list', { indexerAnswer: 'down' }],
    ['the indexer answers no list', 'vault list', { indexerAnswer: 'notAList' }],
    ['the vault records fail', 'vaults', { failing: ['vaultDetails'] }],
    ['the registry batch fails', 'registry reads', { registryDown: true }],
  ]
  for (const [what, step, over] of unreadable) {
    it(`fails the row on the ${step} step, and keeps the others, when ${what}`, async () => {
      const { row, rows } = await guard(world(over))
      expect(row.ok).to.equal(false)
      expect(row.message).to.include(`the ${step} step failed`).and.include('send no relayFreeze')
      expect(row.message).to.not.include('rpc.example').and.not.include('spokeCandidates')
      expect(rows.map((r) => r.guard)).to.include.members(['operator', 'phases', 'lock'])
    })
  }

  const noStack: [string, World['registry']][] = [
    ['records no SpokeRegistry', 'none'],
    ['resolves no v3.3 version', new ProtocolVersionResolutionError('cid 2', 'no entry')],
    ['does not support v3.3', new UnsupportedForProtocolVersionError('spokeRegistry', '3.3', 'not deployed')],
  ]
  for (const [what, registry] of noStack) {
    it(`fails on a chain that ${what}, since nothing was read`, async () => {
      const { row } = await guard(world({ registry }))
      expect(row.ok).to.equal(false)
      expect(row.message).to.include(
        'nothing was checked: send no relayFreeze for this spoke until the SDK resolves a v3.3 SpokeRegistry for the chain'
      )
    })
  }

  for (const name of ['relayArm', 'onboardHub', 'activate', 'relayAbort']) {
    it(`adds no registry row to ${name}`, async () => {
      const { rows, registryReads } = await guardRowsOf(world({ call: { ...ONBOARD, name } }), HUB)
      expect(rows.map((row) => row.guard)).to.not.include('registry')
      expect(registryReads).to.deep.equal([])
    })
  }
})
