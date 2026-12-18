import { expect } from 'chai'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { PoolId } from '../utils/types.js'
import { Pool } from './Pool.js'

const poolId = PoolId.from(1, 1)
const otherPoolId = PoolId.from(1, 2)

const STRATEGIST = '0x00000000000000000000000000000000000000AA'
const SCRIPT = `0x${'AB'.repeat(32)}`
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

type Node = {
  poolId: string
  kind: 'SCRIPT' | 'CALLBACK'
  centrifugeId: number
  createdAt: string
  createdAtTxHash: string
  logIndex: number
}

function run(overrides: Partial<Node> & Pick<Node, 'createdAt' | 'createdAtTxHash'>): Node {
  return { poolId: poolId.toString(), kind: 'SCRIPT', centrifugeId: 1, logIndex: 0, ...overrides }
}

/**
 * The `onchainPmExecutions` connection behind the indexer: it applies the document's own pool filter, `first` and
 * `after` over rows already in the order the document asks for.
 */
function connection(rows: Node[]) {
  return async (_document: string, variables: any) => {
    const { poolId: pool, first, after } = variables
    const matching = rows.filter((row) => row.poolId === pool)
    const start = after === null ? 0 : Number(after)
    const nodes = matching.slice(start, start + first).map(({ poolId: _pool, ...node }) => ({
      ...node,
      strategistAddress: STRATEGIST,
      scriptHash: SCRIPT,
    }))
    const end = start + nodes.length
    return { onchainPmExecutions: { pageInfo: { hasNextPage: end < matching.length, endCursor: String(end) }, nodes } }
  }
}

describe('Pool.onchainPMExecutions', () => {
  let centrifuge: Centrifuge
  let pool: Pool
  let executeGraphql: sinon.SinonStub

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet' })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
    pool = new Pool(centrifuge, poolId)
  })

  afterEach(() => sinon.restore())

  it('gives each script run with its network, time, log index and lowercase strategist, script hash and transaction', async () => {
    executeGraphql.callsFake(
      connection([
        run({
          centrifugeId: 2,
          createdAt: '2026-12-02T10:00:00.000000+00:00',
          createdAtTxHash: `0x${'CD'.repeat(32)}`,
          logIndex: 7,
        }),
      ])
    )

    const runs = await pool.onchainPMExecutions()

    expect(runs).to.have.length(1)
    expect(runs[0]!.createdAt).to.be.instanceOf(Date)
    expect({ ...runs[0]!, createdAt: runs[0]!.createdAt.toISOString() }).to.deep.equal({
      centrifugeId: 2,
      strategistAddress: STRATEGIST.toLowerCase(),
      scriptHash: SCRIPT.toLowerCase(),
      createdAt: '2026-12-02T10:00:00.000Z',
      transactionHash: `0x${'cd'.repeat(32)}`,
      logIndex: 7,
    })
  })

  it('keeps the indexer order and leaves out a callback inside its script', async () => {
    executeGraphql.callsFake(
      connection([
        run({ createdAt: '2026-12-03T00:00:00+00:00', createdAtTxHash: tx(3), logIndex: 4 }),
        run({ kind: 'CALLBACK', createdAt: '2026-12-03T00:00:00+00:00', createdAtTxHash: tx(3), logIndex: 3 }),
        run({ createdAt: '2026-12-02T00:00:00+00:00', createdAtTxHash: tx(2) }),
        run({ poolId: otherPoolId.toString(), createdAt: '2026-12-04T00:00:00+00:00', createdAtTxHash: tx(9) }),
      ])
    )

    const runs = await pool.onchainPMExecutions()

    expect(runs.map((r) => [r.transactionHash, r.logIndex])).to.deep.equal([
      [tx(3), 4],
      [tx(2), 0],
    ])
  })

  it('returns at most `limit` runs, counting script runs and not callbacks', async () => {
    executeGraphql.callsFake(
      connection([
        run({ kind: 'CALLBACK', createdAt: '2026-12-03T00:00:00+00:00', createdAtTxHash: tx(3), logIndex: 1 }),
        run({ createdAt: '2026-12-03T00:00:00+00:00', createdAtTxHash: tx(3) }),
        run({ createdAt: '2026-12-02T00:00:00+00:00', createdAtTxHash: tx(2) }),
        run({ createdAt: '2026-12-01T00:00:00+00:00', createdAtTxHash: tx(1) }),
      ])
    )

    const runs = await pool.onchainPMExecutions({ limit: 2 })

    expect(runs.map((r) => r.transactionHash)).to.deep.equal([tx(3), tx(2)])
    expect(executeGraphql.firstCall.args[1]).to.include({ poolId: poolId.toString(), first: 2 })
  })

  it('is empty for a pool without runs', async () => {
    executeGraphql.callsFake(connection([]))

    expect(await pool.onchainPMExecutions()).to.deep.equal([])
  })

  it('refuses a `limit` outside 1 to 1000 before anything is read', () => {
    for (const limit of [0, -1, 1.5, 1001, Number.NaN]) {
      expect(() => pool.onchainPMExecutions({ limit }), String(limit)).to.throw(RangeError)
    }
    expect(executeGraphql.called).to.equal(false)
  })

  it('refuses a run whose time carries no offset, rather than reading it in the local zone', async () => {
    executeGraphql.callsFake(connection([run({ createdAt: '2026-12-02T10:00:00', createdAtTxHash: tx(1) })]))

    let error: unknown
    try {
      await pool.onchainPMExecutions()
    } catch (e) {
      error = e
    }
    expect(String(error)).to.contain('not an ISO-8601 timestamp')
  })

  it('caches per `limit`, so two sizes are two reads', async () => {
    executeGraphql.callsFake(connection([run({ createdAt: '2026-12-02T00:00:00+00:00', createdAtTxHash: tx(1) })]))

    await pool.onchainPMExecutions({ limit: 1 })
    await pool.onchainPMExecutions({ limit: 1 })
    await pool.onchainPMExecutions({ limit: 2 })

    expect(executeGraphql.callCount).to.equal(2)
  })
})
