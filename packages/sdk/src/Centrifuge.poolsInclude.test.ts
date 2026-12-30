import { expect } from 'chai'
import { firstValueFrom, of } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from './Centrifuge.js'
import { Pool } from './entities/Pool.js'
import { ShareClass } from './entities/ShareClass.js'
import type { PoolSummaryDetails } from './entities/poolSummaries.js'
import type { Query } from './types/query.js'
import { Balance, Price } from './utils/BigInt.js'
import { PoolId, ShareClassId } from './utils/types.js'

const poolId = PoolId.from(1, 1)
const otherPoolId = PoolId.from(1, 2)
const scId = ShareClassId.from(poolId, 1)

const assetOn = (centrifugeId: number, index: number) => ((BigInt(centrifugeId) << 112n) + BigInt(index)).toString()
const USDC = assetOn(1, 1)
const WETH = assetOn(2, 1)
const UNLINKED = assetOn(1, 2)
const E18 = 10n ** 18n
const FIXED = '2026-12-01T00:00:00.000000+00:00'

type Row = Record<string, any>
type Tables = {
  pools: Row[]
  tokens: Row[]
  tokenInstances: Row[]
  vaults: Row[]
  epochOutstandingInvests: Row[]
  epochOutstandingRedeems: Row[]
  epochInvestOrders: Row[]
  epochRedeemOrders: Row[]
  pendingInvestOrders: Row[]
  pendingRedeemOrders: Row[]
  holdingEscrows: Row[]
  holdings: Row[]
  assets: Row[]
}

const conn = (nodes: Row[]) => ({
  totalCount: nodes.length,
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
})

/** chain_v1 as public-api serves it, enough for both `poolSummaries` and the reads behind `pendingAmounts()`. */
function indexer(t: Tables) {
  const asset = (id: string) => t.assets.find((a) => a.id === id) ?? null
  const ofToken = (rows: Row[], tokenId: string) => rows.filter((row) => row.tokenId === tokenId)
  const withAsset = (rows: Row[]): Row[] => rows.map((row) => ({ ...row, asset: asset(row.assetId) }))
  return async (document: string, variables: any) => {
    if (document.includes('currencyAsset')) {
      return {
        pools: conn(
          t.pools.map((pool) => ({
            ...pool,
            currencyAsset: asset(pool.currency),
            tokens: conn(
              t.tokens
                .filter((token) => token.poolId === pool.id)
                .map((token) => ({
                  ...token,
                  tokenInstances: conn(ofToken(t.tokenInstances, token.id)),
                  vaults: conn(ofToken(t.vaults, token.id)),
                  epochOutstandingInvests: conn(withAsset(ofToken(t.epochOutstandingInvests, token.id))),
                  epochOutstandingRedeems: conn(ofToken(t.epochOutstandingRedeems, token.id)),
                  epochInvestOrders: conn(withAsset(ofToken(t.epochInvestOrders, token.id))),
                  epochRedeemOrders: conn(ofToken(t.epochRedeemOrders, token.id)),
                }))
            ),
          }))
        ),
        pendingInvestOrders: conn(t.pendingInvestOrders),
        pendingRedeemOrders: conn(t.pendingRedeemOrders),
        holdingEscrows: conn(
          withAsset(t.holdingEscrows).map((row) => ({
            ...row,
            holding: t.holdings.some((h) => h.tokenId === row.tokenId && h.assetId === row.assetId)
              ? { assetId: row.assetId }
              : null,
          }))
        ),
      }
    }
    const tokenId = variables?.tokenId
    if (document.includes('epochOutstandingInvests(')) {
      return {
        epochOutstandingInvests: conn(ofToken(t.epochOutstandingInvests, tokenId)),
        epochInvestOrders: conn(ofToken(t.epochInvestOrders, tokenId)),
        pendingInvestOrders: conn(ofToken(t.pendingInvestOrders, tokenId)),
        investOrders: conn([]),
      }
    }
    if (document.includes('epochOutstandingRedeems(')) {
      return {
        epochOutstandingRedeems: conn(ofToken(t.epochOutstandingRedeems, tokenId)),
        epochRedeemOrders: conn(ofToken(t.epochRedeemOrders, tokenId)),
        pendingRedeemOrders: conn(ofToken(t.pendingRedeemOrders, tokenId)),
        redeemOrders: conn([]),
      }
    }
    if (document.includes('holdingEscrows(')) {
      return {
        holdingEscrows: conn(ofToken(t.holdingEscrows, tokenId)),
        holdings: conn(ofToken(t.holdings, tokenId)),
        blockchains: conn([1, 2].map((id) => ({ id: String(id), centrifugeId: String(id) }))),
      }
    }
    if (document.includes('vaults(')) return { vaults: conn(ofToken(t.vaults, tokenId)) }
    if (document.includes('assets(')) return { assets: conn(t.assets) }
    if (document.includes('tokens(')) return { tokens: conn(t.tokens) }
    throw new Error(`unexpected document ${document}`)
  }
}

function escrow(assetId: string, price: string | null, protocolVersion: string, address = '0x01') {
  return {
    tokenId: scId.raw,
    assetId,
    centrifugeId: String(Number(BigInt(assetId) >> 112n)),
    escrowAddress: address,
    assetAmount: '0',
    assetPrice: price,
    escrow: { protocolVersion },
  }
}

/**
 * A share class with deposits and redemptions in two assets on two networks, a legacy escrow carrying a stale price,
 * an issued epoch, a revoked epoch and an unlinked vault, none of which may count.
 */
function estate(): Tables {
  return {
    pools: [
      { id: poolId.toString(), centrifugeId: '1', decimals: 6, currency: USDC },
      { id: otherPoolId.toString(), centrifugeId: '1', decimals: 18, currency: '840' },
    ],
    tokens: [
      {
        id: scId.raw,
        poolId: poolId.toString(),
        centrifugeId: '1',
        name: 'Senior',
        symbol: 'SNR',
        decimals: 18,
        tokenPrice: (2n * E18).toString(),
        tokenPriceComputedAt: FIXED,
        isStub: false,
      },
    ],
    tokenInstances: [
      { tokenId: scId.raw, centrifugeId: '1', totalIssuance: '3000000' },
      { tokenId: scId.raw, centrifugeId: '2', totalIssuance: '4000000' },
    ],
    vaults: [
      { tokenId: scId.raw, id: '0xa1', poolId: poolId.toString(), assetId: USDC, centrifugeId: '1', status: 'LINKED' },
      { tokenId: scId.raw, id: '0xa2', poolId: poolId.toString(), assetId: WETH, centrifugeId: '2', status: 'LINKED' },
      {
        tokenId: scId.raw,
        id: '0xa3',
        poolId: poolId.toString(),
        assetId: UNLINKED,
        centrifugeId: '1',
        status: 'UNLINKED',
      },
    ],
    epochOutstandingInvests: [
      { tokenId: scId.raw, assetId: USDC, pendingAssetsAmount: '1000500000' },
      { tokenId: scId.raw, assetId: WETH, pendingAssetsAmount: (3n * E18).toString() },
      { tokenId: scId.raw, assetId: UNLINKED, pendingAssetsAmount: '7000000' },
    ],
    epochOutstandingRedeems: [{ tokenId: scId.raw, assetId: USDC, pendingSharesAmount: (10n * E18).toString() }],
    epochInvestOrders: [
      {
        tokenId: scId.raw,
        assetId: USDC,
        index: 3,
        approvedAt: FIXED,
        issuedAt: null,
        approvedAssetsAmount: '200000000',
      },
      { tokenId: scId.raw, assetId: USDC, index: 2, approvedAt: FIXED, issuedAt: FIXED, approvedAssetsAmount: '9' },
      {
        tokenId: scId.raw,
        assetId: WETH,
        index: 1,
        approvedAt: FIXED,
        issuedAt: null,
        approvedAssetsAmount: E18.toString(),
      },
    ],
    epochRedeemOrders: [
      {
        tokenId: scId.raw,
        assetId: WETH,
        index: 2,
        approvedAt: FIXED,
        revokedAt: null,
        approvedSharesAmount: (4n * E18).toString(),
      },
      { tokenId: scId.raw, assetId: USDC, index: 1, approvedAt: FIXED, revokedAt: FIXED, approvedSharesAmount: '9' },
    ],
    pendingInvestOrders: [
      { tokenId: scId.raw, account: '0xb1', assetId: USDC, queuedAssetsAmount: '30000000', pendingAssetsAmount: '0' },
      { tokenId: scId.raw, account: '0xb2', assetId: USDC, queuedAssetsAmount: '20000000', pendingAssetsAmount: '0' },
    ],
    pendingRedeemOrders: [
      {
        tokenId: scId.raw,
        account: '0xb1',
        assetId: USDC,
        queuedSharesAmount: E18.toString(),
        pendingSharesAmount: '0',
      },
    ],
    holdingEscrows: [
      escrow(USDC, '900000000000000000', '3.2', '0x02'),
      escrow(USDC, E18.toString(), '3.3'),
      escrow(WETH, '2500000000000000000', '3.3'),
    ],
    holdings: [
      { tokenId: scId.raw, assetId: USDC, createdAt: FIXED },
      { tokenId: scId.raw, assetId: WETH, createdAt: FIXED },
    ],
    assets: [
      {
        id: USDC,
        centrifugeId: '1',
        address: '0xc1',
        name: 'USD Coin',
        symbol: 'USDC',
        decimals: 6,
        assetTokenId: '0',
      },
      {
        id: WETH,
        centrifugeId: '2',
        address: '0xc2',
        name: 'Wrapped Ether',
        symbol: 'WETH',
        decimals: 18,
        assetTokenId: '0',
      },
      {
        id: UNLINKED,
        centrifugeId: '1',
        address: '0xc3',
        name: 'Other',
        symbol: 'OTH',
        decimals: 6,
        assetTokenId: '0',
      },
    ],
  }
}

/** The prices the spokes hold on chain, which the current escrow's indexed price mirrors. */
const SPOKE_PRICES: Record<string, Price> = { [USDC]: new Price(E18), [WETH]: new Price(2_500_000_000_000_000_000n) }

describe('Centrifuge.pools({ include })', () => {
  let centrifuge: Centrifuge
  let executeGraphql: sinon.SinonStub

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet', disableRepeatOnEvents: true })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
  })

  afterEach(() => sinon.restore())

  async function totalsOf(tables: Tables) {
    executeGraphql.callsFake(indexer(tables))
    const pools = await centrifuge.pools({ include: { details: true, orderTotals: true } })
    return pools.find((entry) => entry.pool.id.equals(poolId))!.orderTotals[0]!.totals
  }

  it('reads every pool, its details and its order totals in one indexer request', async () => {
    executeGraphql.callsFake(indexer(estate()))

    const pools = await centrifuge.pools({ include: { details: true, orderTotals: true } })

    expect(executeGraphql.callCount).to.equal(1)
    expect(pools.map((entry) => entry.pool.id.toString())).to.deep.equal([poolId.toString(), otherPoolId.toString()])
    expect(pools[1]!.details.shareClasses).to.deep.equal([])
    expect(pools[1]!.orderTotals).to.deep.equal([])
  })

  it('gives each share class the details ShareClass.details() computes, from the indexer', async () => {
    executeGraphql.callsFake(indexer(estate()))

    const [first, second] = await centrifuge.pools({ include: { details: true } })
    const sc = first!.details.shareClasses[0]!

    expect(first!.details.currency).to.deep.equal({ name: 'USD Coin', symbol: 'USDC', decimals: 6 })
    expect(second!.details.currency).to.deep.equal({ name: 'US Dollar', symbol: 'USD', decimals: 18 })
    expect(sc.shareClass.id.equals(scId)).to.equal(true)
    expect([sc.id.raw, sc.name, sc.symbol]).to.deep.equal([scId.raw, 'Senior', 'SNR'])
    expect(sc.totalIssuance.toString()).to.equal('7000000')
    expect(sc.totalIssuance.decimals).to.equal(6)
    expect(sc.pricePerShare!.toFloat()).to.equal(2)
    expect(sc.nav!.toString()).to.equal('14000000')
    expect(sc.priceComputedAt!.toISOString()).to.equal('2026-12-01T00:00:00.000Z')
    expect([sc.hubCentrifugeId, sc.deployedCentrifugeIds]).to.deep.equal([1, [1, 2]])
    expect('orderTotals' in first!).to.equal(false)
  })

  it("gives each share class the totals pendingAmounts() gives it from the same indexer, priced at the current escrow's price", async () => {
    const tables = estate()
    executeGraphql.callsFake(indexer(tables))
    sinon
      .stub(centrifuge, 'protocolContext')
      .returns(of({ batchRequestManager: '0x00', protocolVersion: '3.3' }) as any)
    sinon.stub(Pool.prototype, 'currency').returns(of({ name: 'USD Coin', symbol: 'USDC', decimals: 6 }) as any)
    sinon.stub(ShareClass.prototype, '_holding').returns(of({}) as any)
    sinon
      .stub(ShareClass.prototype, '_assetPrice')
      .callsFake((_centrifugeId, assetId) => of(SPOKE_PRICES[assetId.toString()]!) as any)
    const shareClass = new ShareClass(centrifuge, new Pool(centrifuge, poolId.toString()), scId.raw)

    const expected = await shareClass.pendingAmounts()
    const totals = await totalsOf(tables)

    const queuedInvest = expected.byVault.reduce(
      (acc, vault) => acc.add(vault.queuedInvest.mul(vault.assetPrice).scale(6)),
      new Balance(0n, 6)
    )
    const queuedRedeem = expected.byVault.reduce(
      (acc, vault) => acc.add(vault.queuedRedeem.scale(6)),
      new Balance(0n, 6)
    )
    const asStrings = (t: Record<string, Balance>) =>
      Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.toString()]))
    expect(asStrings(totals!)).to.deep.equal(
      asStrings({ ...expected.shareClassTotals, queuedInvestments: queuedInvest, queuedRedemptions: queuedRedeem })
    )
    // 1000.5 USDC + 3 WETH at 2.5; 200 USDC + 1 WETH at 2.5; 50 USDC; 10, 4 and 1 shares.
    expect(asStrings(totals!)).to.deep.equal({
      pendingInvestments: '1008000000',
      approvedInvestments: '202500000',
      queuedInvestments: '50000000',
      pendingRedemptions: '10000000',
      approvedRedemptions: '4000000',
      queuedRedemptions: '1000000',
    })
    expect(Object.values(totals!).every((amount) => amount.decimals === 6)).to.equal(true)
  })

  it('makes the totals null when an asset with deposits has no escrow to price it, where pendingAmounts() assumes 1', async () => {
    const tables = estate()
    tables.holdingEscrows = tables.holdingEscrows.filter((row) => row.assetId !== WETH)

    expect(await totalsOf(tables)).to.equal(null)
  })

  it('makes the totals null when no escrow of an asset with deposits carries a price', async () => {
    const tables = estate()
    tables.holdingEscrows = tables.holdingEscrows.map((row) =>
      row.assetId === WETH ? { ...row, assetPrice: null } : row
    )

    expect(await totalsOf(tables)).to.equal(null)
  })

  it('makes the totals null when the current escrow has no price, never falling back to the legacy escrow', async () => {
    const tables = estate()
    // The v3.2 escrow keeps its stale 0.9; the v3.3 one has had no price relayed yet.
    tables.holdingEscrows = tables.holdingEscrows.map((row) =>
      row.assetId === USDC && row.escrow.protocolVersion === '3.3' ? { ...row, assetPrice: null } : row
    )

    expect(await totalsOf(tables)).to.equal(null)
  })

  it('still totals a share class whose unpriced asset has no deposits', async () => {
    const tables = estate()
    tables.holdingEscrows = tables.holdingEscrows.filter((row) => row.assetId !== WETH)
    tables.epochOutstandingInvests = tables.epochOutstandingInvests.filter((row) => row.assetId !== WETH)
    tables.epochInvestOrders = tables.epochInvestOrders.filter((row) => row.assetId !== WETH)

    const totals = await totalsOf(tables)

    expect(totals!.pendingInvestments.toString()).to.equal('1000500000')
    expect(totals!.approvedRedemptions.toString()).to.equal('4000000')
  })

  it('prices an asset the hub holds no holding for at 1, as balances() does', async () => {
    const tables = estate()
    tables.holdings = tables.holdings.filter((row) => row.assetId !== WETH)

    const totals = await totalsOf(tables)

    expect(totals!.pendingInvestments.toString()).to.equal('1003500000')
  })

  it('leaves the order collections out of the request without orderTotals', async () => {
    executeGraphql.callsFake(indexer(estate()))

    const pools = await centrifuge.pools({ include: { details: true } })

    expect(executeGraphql.callCount).to.equal(1)
    expect(executeGraphql.firstCall.args[0]).not.to.include('epochInvestOrders')
    expect(pools.map((entry) => Object.keys(entry))).to.deep.equal([
      ['pool', 'details'],
      ['pool', 'details'],
    ])
  })

  for (const include of [{}, { details: false }] as const) {
    it(`reads only the pool list for ${JSON.stringify(include)}, as pools() does`, async () => {
      executeGraphql.resolves({ pools: { nodes: [{ id: poolId.toString(), protocolVersion: '3.3', status: null }] } })

      const pools = await centrifuge.pools({ include })

      expect(executeGraphql.firstCall.args[0]).not.to.include('currencyAsset')
      expect(pools.map((entry) => Object.keys(entry))).to.deep.equal([['pool']])
      expect(pools[0]!.pool.id.equals(poolId)).to.equal(true)
    })
  }

  it("totals a pool whose currency the indexer cannot name in the pool's decimals", async () => {
    const tables = estate()
    tables.pools[0]!.currency = assetOn(1, 9)
    executeGraphql.callsFake(indexer(tables))

    const [first] = await centrifuge.pools({ include: { details: true, orderTotals: true } })

    expect(first!.details.currency).to.equal(null)
    const totals = first!.orderTotals[0]!.totals!
    expect(totals.approvedRedemptions.decimals).to.equal(6)
    expect(totals.approvedRedemptions.toString()).to.equal('4000000')
  })

  it('types a field required for a literal true, optional for a boolean and absent for false or no flag', () => {
    const _typed = (c: Centrifuge, flag: boolean) => ({
      literal: c.pools({ include: { details: true, orderTotals: true } }),
      detailsFlag: c.pools({ include: { details: flag } }),
      totalsFlag: c.pools({ include: { details: true, orderTotals: flag } }),
      off: c.pools({ include: { details: false } }),
      none: c.pools({ include: {} }),
    })
    type Entry<K extends keyof ReturnType<typeof _typed>> =
      ReturnType<typeof _typed>[K] extends Query<(infer E)[]> ? E : never
    type Required<E, F extends string> = F extends keyof E ? (object extends Pick<E, F> ? false : true) : false
    type Optional<E, F extends string> = F extends keyof E ? (object extends Pick<E, F> ? true : false) : false
    type Absent<E, F extends string> = F extends keyof E ? false : true
    const checks: [
      Required<Entry<'literal'>, 'details'>,
      Required<Entry<'literal'>, 'orderTotals'>,
      Optional<Entry<'detailsFlag'>, 'details'>,
      Absent<Entry<'detailsFlag'>, 'orderTotals'>,
      Required<Entry<'totalsFlag'>, 'details'>,
      Optional<Entry<'totalsFlag'>, 'orderTotals'>,
      Absent<Entry<'off'>, 'details'>,
      Absent<Entry<'none'>, 'details'>,
      Absent<Entry<'none'>, 'orderTotals'>,
      PoolSummaryDetails | undefined extends Entry<'detailsFlag'>['details'] ? true : false,
    ] = [true, true, true, true, true, true, true, true, true, true]
    expect(checks.every(Boolean)).to.equal(true)
  })

  it('refuses orderTotals without details as an error where it is subscribed, not a throw where it is built', async () => {
    // @ts-expect-error orderTotals needs details
    const query = centrifuge.pools({ include: { orderTotals: true } })
    const error = await firstValueFrom(query).catch((e: Error) => e)
    expect(String(error)).to.include('orderTotals needs details')
  })

  it('keeps pools() on the pool list alone', async () => {
    executeGraphql.resolves({ pools: { nodes: [{ id: poolId.toString(), protocolVersion: '3.3', status: null }] } })

    const pools = await centrifuge.pools()

    expect(pools.map((pool) => pool.id.toString())).to.deep.equal([poolId.toString()])
    expect(executeGraphql.firstCall.args[0]).not.to.include('currencyAsset')
  })
})
