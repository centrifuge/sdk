import { expect } from 'chai'
import { map, of } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from './Centrifuge.js'
import { PoolId } from './utils/types.js'

const first = PoolId.from(1, 1)
const second = PoolId.from(1, 2)
const third = PoolId.from(2, 1)
const MANAGER = '0x00000000000000000000000000000000000000aa'
const OTHER = '0x00000000000000000000000000000000000000bb'

type ManagerRow = { address: string; poolId: string; centrifugeId: string; isHubManager: boolean }

const mapRows =
  (transform: (rows: any) => unknown) =>
  (source: any) =>
    source.pipe(map(transform))

const conn = (nodes: unknown[]) => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
})

/** public-api as the two reads see it: the pool list, and the manager rows by address. */
function indexer(pools: PoolId[], managers: ManagerRow[]) {
  return async (document: string, variables: any) => {
    if (document.includes('poolManagers(')) {
      expect(document).to.contain('condition: { address: $address }')
      return {
        poolManagers: conn(
          managers
            .filter((row) => row.address === variables.address)
            .map((row) => ({ ...row, isBalancesheetManager: false, crosschainInProgress: null }))
        ),
      }
    }
    if (document.includes('pools(')) {
      return {
        pools: conn(pools.map((id) => ({ id: id.toString(), centrifugeId: '1', decimals: 18, currency: '840' }))),
      }
    }
    throw new Error(`unexpected document ${document}`)
  }
}

describe('Centrifuge.pools({ filter: { hubManager } })', () => {
  let centrifuge: Centrifuge
  let executeGraphql: sinon.SinonStub

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet', disableRepeatOnEvents: true })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
  })

  afterEach(() => sinon.restore())

  const managerOf = (poolId: PoolId, isHubManager = true, address = MANAGER): ManagerRow => ({
    address,
    poolId: poolId.toString(),
    centrifugeId: '1',
    isHubManager,
  })

  it('keeps the pools an address manages from one manager read, in the order the unfiltered list has them', async () => {
    executeGraphql.callsFake(indexer([first, second, third], [managerOf(third), managerOf(first)]))

    const pools = await centrifuge.pools({ filter: { hubManager: MANAGER } })

    expect(pools.map((pool) => pool.id.toString())).to.deep.equal([first.toString(), third.toString()])
    const managerReads = executeGraphql.getCalls().filter((call) => String(call.args[0]).includes('poolManagers('))
    expect(managerReads).to.have.length(1)
  })

  it('matches a checksummed address against the lowercase rows the indexer stores', async () => {
    executeGraphql.callsFake(indexer([first], [managerOf(first)]))

    const pools = await centrifuge.pools({ filter: { hubManager: MANAGER.replace(/aa$/, 'AA') as `0x${string}` } })

    expect(pools.map((pool) => pool.id.toString())).to.deep.equal([first.toString()])
  })

  it('leaves out a pool where the address holds only a spoke role or a revoked hub role', async () => {
    executeGraphql.callsFake(indexer([first, second], [managerOf(first, false), managerOf(second)]))

    const pools = await centrifuge.pools({ filter: { hubManager: MANAGER } })

    expect(pools.map((pool) => pool.id.toString())).to.deep.equal([second.toString()])
  })

  it('leaves out a pool the pool list does not hold, such as a stub', async () => {
    executeGraphql.callsFake(indexer([first], [managerOf(first), managerOf(third)]))

    const pools = await centrifuge.pools({ filter: { hubManager: MANAGER } })

    expect(pools.map((pool) => pool.id.toString())).to.deep.equal([first.toString()])
  })

  it('answers no pools for an address that manages none, and never another address`s pools', async () => {
    executeGraphql.callsFake(indexer([first, second], [managerOf(first, true, OTHER)]))

    expect(await centrifuge.pools({ filter: { hubManager: MANAGER } })).to.deep.equal([])
  })

  it('narrows pools({ include }) the same way, keeping the details of the pools it keeps', async () => {
    executeGraphql.callsFake(indexer([first, second], [managerOf(second)]))
    const summary = (id: PoolId) => ({
      id: id.toString(),
      centrifugeId: '1',
      decimals: 18,
      currency: null,
      currencyAsset: null,
      tokens: [],
    })
    const queryData = (centrifuge as any)._queryData.bind(centrifuge)
    sinon.stub(centrifuge as any, '_queryData').callsFake((name: any, variables: any, transform: any) =>
      name === 'poolSummaries'
        ? of([summary(first), summary(second)]).pipe((source: any) => (transform ? source.pipe(mapRows(transform)) : source))
        : queryData(name, variables, transform)
    )

    const pools = await centrifuge.pools({ include: { details: true }, filter: { hubManager: MANAGER } })

    expect(pools.map(({ pool }) => pool.id.toString())).to.deep.equal([second.toString()])
    expect(pools[0]!.details.currency?.symbol).to.equal('???')
  })
})

