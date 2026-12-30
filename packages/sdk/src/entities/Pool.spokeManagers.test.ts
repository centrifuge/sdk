import { expect } from 'chai'
import { lastValueFrom, of } from 'rxjs'
import sinon from 'sinon'
import { PoolId } from '../utils/types.js'
import { Pool } from './Pool.js'

const centId = 1
const poolId = PoolId.from(centId, 1)

describe('Pool.spokeManagerStatus', () => {
  afterEach(() => {
    sinon.restore()
  })

  const asyncRequestManager = '0x8888888888888888888888888888888888888888'
  const syncManager = '0x9999999999999999999999999999999999999999'
  const shareManager = '0x7777777777777777777777777777777777777777'
  const queueManager = '0x5555555555555555555555555555555555555555'

  function createPoolWithManagers(
    poolManagers: {
      address: `0x${string}`
      centrifugeId: string
      isHubManager?: boolean
      isBalancesheetManager?: boolean
      crosschainInProgress?: 'CanManage' | 'CanNotManage' | null
    }[],
    contextOf: (centrifugeId: number) => Record<string, string> = () => ({ asyncRequestManager, syncManager })
  ) {
    const root = {
      _query: (_keys: unknown, callback: () => unknown) => callback(),
      // `_queryData` resolves a named catalogue entry and returns the rows
      // directly; the old `_queryIndexer` took a GraphQL document and returned
      // the raw envelope.
      _queryData: (name: string) => {
        if (name === 'poolManagers') {
          return of(
            poolManagers.map((m) => ({
              isHubManager: false,
              isBalancesheetManager: false,
              crosschainInProgress: null,
              poolId: poolId.toString(),
              ...m,
            }))
          )
        }

        throw new Error(`Unexpected query: ${name}`)
      },
      protocolContext: sinon
        .stub()
        .callsFake(async ({ centrifugeId }: { centrifugeId: number }) => contextOf(centrifugeId)),
      _transact: sinon.stub(),
    }

    return new Pool(root as any, poolId.raw)
  }

  it('reports confirmed and in-transit managers, tagged by protocol type', async () => {
    const confirmedCustom = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const pendingGrant = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

    const pool = createPoolWithManagers([
      { address: confirmedCustom, centrifugeId: String(centId), isBalancesheetManager: true },
      { address: asyncRequestManager, centrifugeId: String(centId), isBalancesheetManager: true },
      { address: pendingGrant, centrifugeId: String(centId), crosschainInProgress: 'CanManage' },
    ])

    const status = await lastValueFrom(pool.spokeManagerStatus())

    expect(status).to.have.length(3)

    const custom = status.find((s) => s.address === confirmedCustom)
    expect(custom?.type).to.equal('Custom')
    expect(custom?.isBalancesheetManager).to.equal(true)
    expect(custom?.crosschainInProgress).to.equal(null)

    const protocolManager = status.find((s) => s.address === asyncRequestManager)
    expect(protocolManager?.type).to.equal('AsyncRequestManager')

    const pending = status.find((s) => s.address === pendingGrant)
    expect(pending?.isBalancesheetManager).to.equal(false)
    expect(pending?.crosschainInProgress).to.equal('CanManage')
  })

  it('excludes managers that are neither confirmed nor in transit', async () => {
    const settledNonManager = '0xcccccccccccccccccccccccccccccccccccccccc'

    const pool = createPoolWithManagers([{ address: settledNonManager, centrifugeId: String(centId) }])

    const status = await lastValueFrom(pool.spokeManagerStatus())

    expect(status).to.have.length(0)
  })

  it('types the ShareManager as a protocol manager on a chain whose context lists it', async () => {
    const pool = createPoolWithManagers(
      [{ address: shareManager, centrifugeId: String(centId), isBalancesheetManager: true }],
      () => ({ asyncRequestManager, syncManager, shareManager })
    )

    const status = await lastValueFrom(pool.spokeManagerStatus())

    expect(status[0]?.type).to.equal('ShareManager')
  })

  it('types the QueueManager as a protocol manager', async () => {
    const pool = createPoolWithManagers(
      [{ address: queueManager, centrifugeId: String(centId), isBalancesheetManager: true }],
      () => ({ asyncRequestManager, syncManager, queueManager })
    )

    const status = await lastValueFrom(pool.spokeManagerStatus())

    expect(status[0]?.type).to.equal('QueueManager')
  })

  it("compares each manager with its own chain's contracts, not the hub's", async () => {
    const spokeId = 2
    const spokeShareManager = '0x6666666666666666666666666666666666666666'
    const pool = createPoolWithManagers(
      [
        { address: shareManager, centrifugeId: String(centId), isBalancesheetManager: true },
        { address: shareManager, centrifugeId: String(spokeId), isBalancesheetManager: true },
        { address: spokeShareManager, centrifugeId: String(spokeId), isBalancesheetManager: true },
      ],
      (centrifugeId) => ({
        asyncRequestManager,
        syncManager,
        shareManager: centrifugeId === spokeId ? spokeShareManager : shareManager,
      })
    )

    const status = await lastValueFrom(pool.spokeManagerStatus())
    const typeOf = (address: string, centrifugeId: number) =>
      status.find((s) => s.address === address && s.centrifugeId === centrifugeId)?.type

    expect(typeOf(shareManager, centId)).to.equal('ShareManager')
    expect(typeOf(shareManager, spokeId)).to.equal('Custom')
    expect(typeOf(spokeShareManager, spokeId)).to.equal('ShareManager')
  })

  it('types no ShareManager on a v3.2 chain, whose context has none', async () => {
    const pool = createPoolWithManagers([
      { address: shareManager, centrifugeId: String(centId), isBalancesheetManager: true },
    ])

    const status = await lastValueFrom(pool.spokeManagerStatus())

    expect(status[0]?.type).to.equal('Custom')
  })

  it('keeps balanceSheetManagerStatus as an alias', async () => {
    const pool = createPoolWithManagers(
      [{ address: shareManager, centrifugeId: String(centId), isBalancesheetManager: true }],
      () => ({ asyncRequestManager, syncManager, shareManager })
    )

    expect(await lastValueFrom(pool.balanceSheetManagerStatus())).to.deep.equal(
      await lastValueFrom(pool.spokeManagerStatus())
    )
  })
})
