import { expect } from 'chai'
import { of } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { Balance } from '../utils/BigInt.js'
import { AssetId, PoolId, ShareClassId } from '../utils/types.js'
import { HOLDING_SNAPSHOTS_POLL_INTERVAL, toHoldingSnapshots } from './holdingSnapshots.js'
import { Pool } from './Pool.js'
import { ShareClass } from './ShareClass.js'

const poolId = PoolId.from(1, 1)
const scId = ShareClassId.from(poolId, 1)
const assetId = AssetId.from(1, 3)
const ESCROW = '0x8acfb448f50481a74062f0b2001ffd7aac114c53'
const CHECKSUMMED = '0x8ACFb448F50481a74062F0b2001FFd7aaC114C53'

/** A snapshot row as public-api writes it: a day boundary with six fraction digits and an offset. */
const row = (day: string, assetAmount: string | null) => ({
  timestamp: `${day}T00:00:00.000000+00:00`,
  assetAmount,
})

describe('ShareClass.holdingSnapshots', () => {
  let centrifuge: Centrifuge
  let shareClass: ShareClass
  let executeGraphql: sinon.SinonStub
  let assetDecimals: sinon.SinonStub

  /**
   * The escrow's `asset` and `snapshots` relations, newest first, for the one escrow the indexer knows. `asset` is
   * null for an escrow whose asset the indexer has no row for.
   */
  function indexerHolds(nodes: ReturnType<typeof row>[], asset: { decimals: number } | null = { decimals: 6 }) {
    executeGraphql.callsFake(async (_document: string, variables: any) => ({
      holdingEscrow:
        variables.tokenId === scId.raw && variables.assetId === assetId.toString() && variables.escrowAddress === ESCROW
          ? { asset, snapshots: { nodes: nodes.slice(0, variables.first) } }
          : null,
    }))
  }

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet' })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
    assetDecimals = sinon.stub(centrifuge, '_assetDecimals').returns(of(18) as any)
    shareClass = new ShareClass(centrifuge, new Pool(centrifuge, poolId), scId)
  })

  afterEach(() => sinon.restore())

  it("gives the amount of each day in the decimals of the indexer's asset row, newest first, without an RPC read", async () => {
    indexerHolds([row('2026-12-12', '980004'), row('2026-12-11', '1000000')])

    const snapshots = await shareClass.holdingSnapshots(assetId, ESCROW)

    expect(snapshots.map((s) => s.timestamp.toISOString())).to.deep.equal([
      '2026-12-12T00:00:00.000Z',
      '2026-12-11T00:00:00.000Z',
    ])
    expect(snapshots[0]!.amount).to.be.instanceOf(Balance)
    expect(snapshots[0]!.amount.decimals).to.equal(6)
    expect(snapshots[0]!.amount.toBigInt()).to.equal(980004n)
    expect(snapshots[1]!.amount.toFloat()).to.equal(1)
    expect(assetDecimals.called).to.equal(false)
  })

  it('takes other decimals from the asset row too', async () => {
    indexerHolds([row('2026-12-12', '1500000000000000000')], { decimals: 18 })

    const [snapshot] = await shareClass.holdingSnapshots(assetId, ESCROW)

    expect(snapshot!.amount.decimals).to.equal(18)
    expect(snapshot!.amount.toFloat()).to.equal(1.5)
  })

  it('is empty, as balances() leaves the escrow out, when the indexer has no row for the asset', async () => {
    indexerHolds([row('2026-12-12', '980004')], null)

    expect(await shareClass.holdingSnapshots(assetId, ESCROW)).to.deep.equal([])
    expect(assetDecimals.called).to.equal(false)
  })

  it('finds the same rows for a checksummed escrow, which the indexer is asked for lowercase', async () => {
    indexerHolds([row('2026-12-12', '980004')])

    const lower = await shareClass.holdingSnapshots(assetId, ESCROW)
    const checksummed = await shareClass.holdingSnapshots(assetId, CHECKSUMMED)

    expect(checksummed).to.deep.equal(lower)
    expect(executeGraphql.lastCall.args[1].escrowAddress).to.equal(ESCROW)
  })

  it('asks for the share class, asset and escrow, and passes the limit through', async () => {
    indexerHolds([row('2026-12-12', '1'), row('2026-12-11', '2'), row('2026-12-10', '3')])

    const snapshots = await shareClass.holdingSnapshots(assetId, ESCROW, { limit: 2 })

    expect(snapshots).to.have.length(2)
    expect(executeGraphql.firstCall.args[1]).to.deep.equal({
      tokenId: scId.raw,
      assetId: assetId.toString(),
      escrowAddress: ESCROW,
      first: 2,
    })
  })

  it('asks for the catalogue ceiling of 1000 when no limit is given', async () => {
    indexerHolds([])

    await shareClass.holdingSnapshots(assetId, ESCROW)

    expect(executeGraphql.firstCall.args[1].first).to.equal(1000)
  })

  it('is empty for an escrow the indexer does not know', async () => {
    indexerHolds([row('2026-12-12', '1')])

    expect(await shareClass.holdingSnapshots(assetId, '0x0000000000000000000000000000000000000001')).to.deep.equal([])
  })

  it('fails rather than shows a snapshot without an amount as an empty day', () => {
    expect(() => toHoldingSnapshots({ assetDecimals: 6, snapshots: [row('2026-12-12', null)] }, ESCROW)).to.throw(
      'without an amount'
    )
  })

  it('fails on a timestamp without an offset, which names no instant', () => {
    expect(() =>
      toHoldingSnapshots(
        { assetDecimals: 6, snapshots: [{ timestamp: '2026-12-12T00:00:00', assetAmount: '1' }] },
        ESCROW
      )
    ).to.throw('not an ISO-8601 timestamp')
  })

  it('caches one query per asset, escrow and limit, whatever the letter case of the escrow', () => {
    const other = AssetId.from(1, 4)

    expect(shareClass.holdingSnapshots(assetId, ESCROW)).to.equal(shareClass.holdingSnapshots(assetId, CHECKSUMMED))
    expect(shareClass.holdingSnapshots(assetId, ESCROW)).to.equal(shareClass.holdingSnapshots(assetId, ESCROW, {}))
    expect(shareClass.holdingSnapshots(assetId, ESCROW)).to.equal(
      shareClass.holdingSnapshots(assetId, ESCROW, { limit: 1000 })
    )
    expect(shareClass.holdingSnapshots(assetId, ESCROW)).to.not.equal(shareClass.holdingSnapshots(other, ESCROW))
    expect(shareClass.holdingSnapshots(assetId, ESCROW, { limit: 30 })).to.not.equal(
      shareClass.holdingSnapshots(assetId, ESCROW, { limit: 365 })
    )
    expect(shareClass.holdingSnapshots(assetId, ESCROW)).to.not.equal(
      shareClass.holdingSnapshots(assetId, '0x0000000000000000000000000000000000000001')
    )
  })

  it('polls hourly, like the reports over the daily snapshots', () => {
    const queryData = sinon.spy(centrifuge, '_queryData')

    shareClass.holdingSnapshots(assetId, ESCROW).subscribe().unsubscribe()

    expect(queryData.firstCall.args[3]).to.equal(HOLDING_SNAPSHOTS_POLL_INTERVAL)
    expect(HOLDING_SNAPSHOTS_POLL_INTERVAL).to.equal(60 * 60 * 1000)
  })

  it('refuses a limit outside 1 to 1000 before asking the indexer', () => {
    for (const limit of [0, -1, 1001, 1.5, Number.NaN]) {
      expect(() => shareClass.holdingSnapshots(assetId, ESCROW, { limit }), String(limit)).to.throw(
        RangeError,
        '"limit"'
      )
    }
    expect(executeGraphql.called).to.equal(false)
  })
})
