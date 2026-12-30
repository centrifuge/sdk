import { expect } from 'chai'
import { throwError } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { PoolId, ShareClassId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { labelPoolRoles, protocolContractName, type RoleChainContracts } from './poolRoleContracts.js'
import type { PoolRole } from './poolRoles.js'

const poolId = PoolId.from(1, 1)
const scId = ShareClassId.from(poolId, 1)

const HOOK = '0x8e680873b4c77e6088b4ba0abd59d100c3d224a4'
const OLD_HOOK = '0xd5b243f05b2906f1f6c80c6096945faada0731c1'
const HOLDER = '0x75e575b86e9aa861d4c30eb8b4852603bae7c84e'

/** A row as public-api answers it, before the adapter renames its columns. */
function node(row: Record<string, unknown>) {
  return {
    centrifugeId: '1',
    role: 'BRIDGER',
    sourceAddress: '0x6a5fde6d790993a3e5d07d7d05f1345354470f48',
    tokenId: '',
    address: HOLDER,
    holderCentrifugeId: '',
    isEnabled: true,
    updatedAt: '2026-12-01T10:00:00.000000+00:00',
    ...row,
  }
}

const page = (nodes: unknown[]) => ({ poolRoles: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } })
const hooks = (instances: { centrifugeId: string; hook: string | null }[]) => ({
  tokens: {
    nodes: [
      {
        id: scId.raw,
        tokenInstances: {
          nodes: instances.map(({ centrifugeId, hook }) => ({ centrifugeId, transferHook: hook ? { hook } : null })),
        },
      },
    ],
  },
})

describe('Pool.roles', () => {
  let centrifuge: Centrifuge
  let pool: Pool
  let executeGraphql: sinon.SinonStub
  let chainContracts: sinon.SinonStub

  const answer = (
    nodes: unknown[],
    instances: { centrifugeId: string; hook: string | null }[] = [],
    hubManagers: { address: string; centrifugeId: string }[] = [],
    spokeManagers: { address: string; centrifugeId: string }[] = []
  ) => {
    executeGraphql.callsFake(async (document: string) =>
      document.includes('poolManagers(')
        ? {
            poolManagers: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                ...hubManagers.map((manager) => ({ ...manager, isHubManager: true, isBalancesheetManager: false })),
                ...spokeManagers.map((manager) => ({ ...manager, isHubManager: false, isBalancesheetManager: true })),
              ],
            },
          }
        : document.includes('poolRoles(')
          ? page(nodes)
          : hooks(instances)
    )
  }

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet' })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
    pool = new Pool(centrifuge, poolId)
    chainContracts = sinon.stub(pool, '_roleChainContracts').resolves(new Map())
  })

  afterEach(() => sinon.restore())

  it('reads the roles of the pool alone, ordered by primary key', async () => {
    answer([])

    expect(await pool.roles()).to.deep.equal([])

    const roles = executeGraphql.getCalls().find((call) => call.args[0].includes('poolRoles('))!
    expect(roles.args[0]).to.contain('filter: { poolId: { equalTo: $poolId } }')
    expect(roles.args[0]).to.contain('orderBy: PRIMARY_KEY_ASC')
    expect(roles.args[1]).to.include({ poolId: poolId.toString() })
  })

  it('leaves a revoked grant out unless it is asked for', async () => {
    answer([node({}), node({ address: '0x00000000000000000000000000000000000000aa', isEnabled: false })])

    expect((await pool.roles()).map((role) => role.isEnabled)).to.deep.equal([true])
    expect((await pool.roles({ includeRevoked: true })).map((role) => role.isEnabled)).to.deep.equal([true, false])
  })

  it('names a pool-wide role with no share class and the holder on the contract chain', async () => {
    answer([node({ centrifugeId: '3' })])

    const [role] = await pool.roles()

    expect(role).to.deep.include({
      role: 'Bridger',
      centrifugeId: 3,
      holder: HOLDER,
      holderCentrifugeId: 3,
      shareClassId: null,
      current: null,
    })
  })

  it('returns a 32-byte NAV manager holder whole, with the chain it sends from', async () => {
    const sender = `0x${'ab'.repeat(32)}`
    answer([node({ role: 'NAV_MANAGER', centrifugeId: '3', address: sender, holderCentrifugeId: '1' })])

    const [role] = await pool.roles()

    expect(role).to.deep.include({ role: 'NavManager', holder: sender, centrifugeId: 3, holderCentrifugeId: 1 })
  })

  it('marks a hook manager current only while the share token points at its hook on that chain', async () => {
    answer(
      [
        node({ role: 'HOOK_MANAGER', centrifugeId: '1', sourceAddress: HOOK, tokenId: scId.raw }),
        node({ role: 'HOOK_MANAGER', centrifugeId: '3', sourceAddress: OLD_HOOK, tokenId: scId.raw }),
        node({ role: 'HOOK_MANAGER', centrifugeId: '9', sourceAddress: HOOK, tokenId: scId.raw }),
      ],
      [
        { centrifugeId: '1', hook: HOOK.toUpperCase().replace('0X', '0x') },
        { centrifugeId: '3', hook: HOOK },
        { centrifugeId: '9', hook: null },
      ]
    )

    const roles = await pool.roles()

    expect(roles.map((role) => role.current)).to.deep.equal([true, false, null])
    expect(roles[0]!.shareClassId!.equals(scId)).to.equal(true)
  })

  it('leaves current null for a share token ward, which is granted on the token and not on a hook', async () => {
    answer(
      [node({ role: 'SHARE_TOKEN_WARD', sourceAddress: HOOK, tokenId: scId.raw })],
      [{ centrifugeId: '1', hook: HOOK }]
    )

    expect((await pool.roles())[0]!.current).to.equal(null)
  })

  it('reads the request managers and sentinels the v3.3 indexer lists', async () => {
    answer([
      node({ role: 'HUB_REQUEST_MANAGER', holderCentrifugeId: '3' }),
      node({ role: 'REQUEST_MANAGER', centrifugeId: '3' }),
      node({ role: 'SENTINEL' }),
    ])

    const roles = await pool.roles()

    expect(roles.map((role) => [role.role, role.holderCentrifugeId])).to.deep.equal([
      ['HubRequestManager', 3],
      ['RequestManager', 3],
      ['Sentinel', 1],
    ])
  })

  it('lists only the current holder of a request manager slot, whose replaced holder reads revoked', async () => {
    answer([
      node({ role: 'REQUEST_MANAGER', address: '0x00000000000000000000000000000000000000aa', isEnabled: false }),
      node({ role: 'REQUEST_MANAGER' }),
    ])

    expect((await pool.roles()).map((role) => role.holder)).to.deep.equal([HOLDER])
  })

  it('counts a sentinel only while its Supervisor is a hub manager of the pool, since anyone can deploy one', async () => {
    const SUPERVISOR = '0x1111111111111111111111111111111111111111'
    const STRAY = '0x2222222222222222222222222222222222222222'
    answer(
      [node({ role: 'SENTINEL', sourceAddress: SUPERVISOR }), node({ role: 'SENTINEL', sourceAddress: STRAY })],
      [],
      [{ address: SUPERVISOR, centrifugeId: '1' }]
    )

    expect((await pool.roles()).map((role) => role.current)).to.deep.equal([true, false])
  })

  it('leaves out a role kind this release does not know, so a new kind on the indexer does not fail the read', async () => {
    answer([node({ role: 'SOMETHING_NEW' }), node({})])

    expect((await pool.roles()).map((role) => role.role)).to.deep.equal(['Bridger'])
  })

  it('leaves out a grant a contract of a protocol version the pool no longer uses made, unless stale grants are asked for', async () => {
    const OLD_REGISTRY = '0x19f46d8130e610c6c0f0116ea40fb781defade93'
    const REGISTRY = '0xc81236a945503dda6ecc4e544a5060a554e58745'
    answer([
      node({ role: 'HUB_REQUEST_MANAGER', sourceAddress: OLD_REGISTRY, address: OLD_BRM }),
      node({ role: 'HUB_REQUEST_MANAGER', sourceAddress: REGISTRY, address: BRM }),
    ])
    chainContracts.resolves(
      new Map([
        [
          1,
          chain(
            {
              [OLD_REGISTRY]: { contract: 'hubRegistry', abiVersion: 'v3_2' },
              [REGISTRY]: { contract: 'hubRegistry', abiVersion: 'v3_3' },
              [OLD_BRM]: { contract: 'batchRequestManager', abiVersion: 'v3_2' },
              [BRM]: { contract: 'batchRequestManager', abiVersion: 'v3_3' },
            },
            [REGISTRY, BRM]
          ),
        ],
      ])
    )

    expect((await pool.roles()).map((role) => [role.holder, role.stale])).to.deep.equal([[BRM, false]])
    expect((await pool.roles({ includeStale: true })).map((role) => [role.holder, role.stale])).to.deep.equal([
      [OLD_BRM, true],
      [BRM, false],
    ])
  })
  it('lists each spoke manager once per network, granted by the BalanceSheet that applies there, named when it is a protocol contract', async () => {
    const SPOKE = '0x00000000000000000000000000000000000000b5'
    const ARM = '0x6be3000000000000000000000000000000000000'
    const WALLET = '0x491edfb0b8b608044e227225c715981a30f3a44e'
    answer(
      [],
      [],
      [],
      [
        { address: ARM, centrifugeId: '1' },
        { address: ARM, centrifugeId: '1' },
        { address: WALLET, centrifugeId: '1' },
      ]
    )
    chainContracts.resolves(
      new Map([
        [
          1,
          {
            ...chain({ [ARM]: { contract: 'asyncRequestManager', abiVersion: 'v3_3' } }, [SPOKE, ARM]),
            balanceSheet: SPOKE,
          },
        ],
      ])
    )

    const roles = await pool.roles()

    expect(chainContracts.firstCall.args[0]).to.deep.equal([1])
    expect(
      roles.map((role) => [
        role.role,
        role.holder,
        role.sourceAddress,
        role.holderContract?.name ?? null,
        role.updatedAt,
      ])
    ).to.deep.equal([
      ['SpokeManager', ARM, SPOKE, 'Async Request Manager', null],
      ['SpokeManager', WALLET, SPOKE, null, null],
    ])
  })
  it('leaves out the spoke managers of a network whose protocol context could not be read, and keeps the others', async () => {
    const SPOKE = '0x00000000000000000000000000000000000000b5'
    const warn = sinon.stub(console, 'warn')
    answer([], [], [], [
      { address: HOLDER, centrifugeId: '1' },
      { address: HOLDER, centrifugeId: '2' },
    ])
    chainContracts.resolves(new Map([[1, { ...chain({}, null), balanceSheet: SPOKE }]]))

    const roles = await pool.roles()

    expect(roles.map((role) => [role.role, role.centrifugeId])).to.deep.equal([['SpokeManager', 1]])
    expect(warn.calledWithMatch(/centrifugeId 2/)).to.equal(true)
  })

  it('lists the granted roles when the spoke managers cannot be read', async () => {
    sinon.stub(console, 'warn')
    sinon.stub(pool, '_managers').returns(throwError(() => new Error('indexer down')) as any)
    answer([node({})])

    expect((await pool.roles()).map((role) => role.role)).to.deep.equal(['Bridger'])
  })

  it('loads the network of each holder as well as each grant', async () => {
    answer([node({ role: 'NAV_MANAGER', centrifugeId: '3', holderCentrifugeId: '1' })])

    await pool.roles()

    expect(chainContracts.firstCall.args[0]).to.have.members([1, 3])
  })

  it('names no holder when the address book and the protocol context cannot be read, and lists the roles anyway', async () => {
    chainContracts.restore()
    sinon.stub(console, 'warn')
    sinon.stub(centrifuge, '_addressBook').rejects(new Error('no book'))
    sinon.stub(centrifuge, 'protocolContext').returns(throwError(() => new Error('no context')) as any)
    answer([node({})])

    const roles = await pool.roles()

    expect(roles.map((role) => [role.role, role.holderContract, role.stale])).to.deep.equal([['Bridger', null, false]])
  })

  it('reads the contract names once per set of networks while they are cached', async () => {
    chainContracts.restore()
    sinon.stub(console, 'warn')
    const book = sinon.stub(centrifuge, '_addressBook').rejects(new Error('no book'))
    sinon.stub(centrifuge, 'protocolContext').returns(throwError(() => new Error('no context')) as any)
    answer([])

    await pool._roleChainContracts([3, 1])
    await pool._roleChainContracts([1, 3])

    expect(book.callCount).to.equal(1)
  })
})

const BRM = '0x84c204480198a2780c00aca262fd96778031bb41'
const OLD_BRM = '0xc52bd1bdfa0135147d3f01a0b6d6cd0a831dfe77'

function chain(
  book: Record<string, { contract: string; abiVersion: string }>,
  poolContracts: string[] | null,
  deployments: Record<string, { key: string; name: string }> = {},
  protocolVersion: string | null = '3.3'
): RoleChainContracts {
  return {
    book: (address) => book[address],
    poolContracts: poolContracts && new Set(poolContracts),
    protocolVersion,
    balanceSheet: null,
    deployments: new Map(Object.entries(deployments).map(([a, d]) => [a, { ...d, protocolVersion: null }])),
  }
}

function role(fields: Partial<PoolRole>): PoolRole {
  return {
    role: 'Bridger',
    centrifugeId: 1,
    sourceAddress: '0x6a5fde6d790993a3e5d07d7d05f1345354470f48',
    shareClassId: null,
    holder: HOLDER,
    holderCentrifugeId: 1,
    isEnabled: true,
    current: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
    holderContract: null,
    stale: false,
    ...fields,
  }
}

describe('labelPoolRoles', () => {
  const RAMP = '0x987e6723e6b73814dadafe05c68af815c1e984b4'
  const SAFE = '0x9711730060c73ee7fcfe1890e8a0993858a7d225'
  const ROOT = '0x7ed48c31f2fdc40d37407cbabf0870b2b688368f'
  const TOKEN = '0x00000000000000000000000000000000000000cc'
  const SUPERVISOR = '0x00000000000000000000000000000000000000dd'

  it("names a holder from the address book of any version, the pool's deployments, its Supervisor and the guardian Safe, and leaves a wallet unnamed", () => {
    const chains = new Map([
      [
        1,
        chain(
          {
            [BRM]: { contract: 'batchRequestManager', abiVersion: 'v3_3' },
            [ROOT]: { contract: 'root', abiVersion: 'v3_1' },
          },
          null,
          {
            [RAMP]: { key: 'onOffRampManager', name: 'On/Off Ramp Manager' },
            [SAFE]: { key: 'protocolGuardianSafe', name: 'Protocol Guardian' },
          }
        ),
      ],
    ])
    const labelled = labelPoolRoles(
      [
        role({ holder: BRM }),
        role({ holder: ROOT, role: 'ShareTokenWard', sourceAddress: TOKEN }),
        role({ holder: RAMP }),
        role({ holder: SAFE }),
        role({ holder: SUPERVISOR }),
        role({ role: 'Sentinel', sourceAddress: SUPERVISOR, holder: HOLDER }),
      ],
      chains,
      false
    )

    expect(labelled.map((r) => r.holderContract)).to.deep.equal([
      { key: 'batchRequestManager', name: 'Batch Request Manager', protocolVersion: '3.3' },
      { key: 'root', name: 'Root', protocolVersion: '3.1' },
      { key: 'onOffRampManager', name: 'On/Off Ramp Manager', protocolVersion: null },
      { key: 'protocolGuardianSafe', name: 'Protocol Guardian', protocolVersion: null },
      { key: 'supervisor', name: 'Supervisor', protocolVersion: null },
      null,
    ])
  })

  it("never calls a grant stale when the source is no versioned singleton, or when the pool's contracts could not be read", () => {
    const HOOK = '0x00000000000000000000000000000000000000ee'
    const OLD = '0x00000000000000000000000000000000000000ff'
    const book = {
      [HOOK]: { contract: 'fullRestrictionsHook', abiVersion: 'v3_2' },
      [OLD]: { contract: 'hubRegistry', abiVersion: 'v3_2' },
    }
    const roles = [
      role({ role: 'HookManager', sourceAddress: HOOK }),
      role({ role: 'ShareTokenWard', sourceAddress: TOKEN }),
    ]

    expect(labelPoolRoles(roles, new Map([[1, chain(book, [])]]), false).map((r) => r.stale)).to.deep.equal([
      false,
      false,
    ])
    expect(labelPoolRoles([role({ sourceAddress: OLD })], new Map([[1, chain(book, null, {}, null)]]), false)).to.have.length(1)
  })

  it('keeps a grant by a current-version contract the context does not name, and by an older contract the context reuses', () => {
    const UNNAMED = '0x00000000000000000000000000000000000000a1'
    const REUSED = '0x00000000000000000000000000000000000000a2'
    const book = {
      [UNNAMED]: { contract: 'somethingNew', abiVersion: 'v3_3' },
      [REUSED]: { contract: 'batchRequestManager', abiVersion: 'v3_1' },
    }

    const v33 = labelPoolRoles([role({ sourceAddress: UNNAMED })], new Map([[1, chain(book, [])]]), false)
    const v32 = labelPoolRoles([role({ sourceAddress: REUSED })], new Map([[1, chain(book, [REUSED], {}, '3.2')]]), false)

    expect([...v33, ...v32].map((r) => r.stale)).to.deep.equal([false, false])
  })

  it("names a holder on its own network, where a NAV manager or a hub-sent request manager sits", () => {
    const ARM = '0x00000000000000000000000000000000000000a3'
    const chains = new Map([
      [1, chain({}, null)],
      [8453, chain({ [ARM]: { contract: 'asyncRequestManager', abiVersion: 'v3_3' } }, null)],
    ])

    const [labelled] = labelPoolRoles([role({ role: 'RequestManager', holder: ARM, holderCentrifugeId: 8453 })], chains, false)

    expect(labelled!.holderContract?.name).to.equal('Async Request Manager')
  })

  it("names a Supervisor only on the network of its enabled sentinel grant", () => {
    const chains = new Map([
      [1, chain({}, null)],
      [2, chain({}, null)],
    ])
    const labelled = labelPoolRoles(
      [
        role({ role: 'Sentinel', centrifugeId: 1, sourceAddress: SUPERVISOR, holder: HOLDER }),
        role({ role: 'Sentinel', centrifugeId: 2, sourceAddress: RAMP, holder: HOLDER, isEnabled: false }),
        role({ holder: SUPERVISOR, centrifugeId: 1, holderCentrifugeId: 1 }),
        role({ holder: SUPERVISOR, centrifugeId: 2, holderCentrifugeId: 2 }),
        role({ holder: RAMP, centrifugeId: 2, holderCentrifugeId: 2 }),
      ],
      chains,
      false
    )

    expect(labelled.slice(2).map((r) => r.holderContract?.key ?? null)).to.deep.equal(['supervisor', null, null])
  })

  it('leaves a 32-byte holder unnamed', () => {
    const sender = `0x${'ab'.repeat(32)}` as const
    expect(
      labelPoolRoles([role({ holder: sender })], new Map([[1, chain({}, null)]]), false)[0]!.holderContract
    ).to.equal(null)
  })
})

describe('protocolContractName', () => {
  it('names a contract from its address book key or its type name', () => {
    expect(
      [
        'adapterFailover',
        'batchRequestManager',
        'shareTokenRegistrar',
        'AsyncRequestManager',
        'root',
        'vaultRouter',
        'tokenBridge',
        'OnOffRampManager',
        'ShareManager',
        'MerkleProofManager',
        'navManager',
        'NAVManager',
        'CCIPAdapter',
        'NavManager',
      ].map(protocolContractName)
    ).to.deep.equal([
      'Adapter Failover',
      'Batch Request Manager',
      'Share Token Registrar',
      'Async Request Manager',
      'Root',
      'Vault Router',
      'Token Bridge',
      'On/Off Ramp Manager',
      'Share Manager',
      'Merkle Proof Manager',
      'NAV Manager',
      'NAV Manager',
      'CCIP Adapter',
      'NAV Manager',
    ])
  })
})
