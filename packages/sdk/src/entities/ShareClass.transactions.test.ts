import type { TokenTransactionType } from './tokenTransactions.js'
import { expect } from 'chai'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { Balance, Price } from '../utils/BigInt.js'
import { AssetId, PoolId, ShareClassId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { ShareClass } from './ShareClass.js'

const poolId = PoolId.from(1, 1)
const scId = ShareClassId.from(poolId, 1)
const usdc = AssetId.from(1, 1)

const SENDER = '0x51fc00000000000000000000000000000000c44c'
const ESCROW = '0xc42f00000000000000000000000000000000e38d'

/** A row as public-api answers it, before the adapter renames its columns. */
function node(row: { type: TokenTransactionType } & Record<string, unknown>) {
  return {
    account: SENDER,
    fromAccount: null,
    toAccount: null,
    fromCentrifugeId: null,
    toCentrifugeId: null,
    holderKind: 'INVESTOR',
    centrifugeId: '1',
    epochIndex: null,
    tokenAmount: '0',
    tokenPrice: '0',
    currencyAmount: '0',
    createdAt: '2026-12-01T10:00:00.000000+00:00',
    createdAtTxHash: `0x${'aa'.repeat(32)}`,
    createdAtLogIndex: 1,
    token: { name: 'Token', symbol: 'TKN', decimals: 18 },
    currencyAsset: null,
    ...row,
  }
}

describe('ShareClass.transactions', () => {
  let centrifuge: Centrifuge
  let shareClass: ShareClass
  let executeGraphql: sinon.SinonStub

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet' })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
    shareClass = new ShareClass(centrifuge, new Pool(centrifuge, poolId), scId)
  })

  afterEach(() => sinon.restore())

  it('reads every holder of the share class in one request, narrowed to the types on the server', async () => {
    executeGraphql.resolves({ investorTransactions: { nodes: [], totalCount: 0 } })

    await shareClass.transactions({ types: ['TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_OUT'], limit: 20, offset: 40 })

    expect(executeGraphql.callCount).to.equal(1)
    const variables = executeGraphql.firstCall.args[1]
    expect(variables).to.deep.include({ first: 20, offset: 40 })
    expect(variables.filter).to.deep.equal({
      poolId: { equalTo: poolId.toString() },
      tokenId: { equalTo: scId.raw },
      type: { in: ['TRANSFER_IN', 'TRANSFER_OUT'] },
    })
  })

  it('gives a transfer its sender and no asset side even when the indexer left one, a burn its escrow, and an order row its asset side', async () => {
    executeGraphql.resolves({
      investorTransactions: {
        nodes: [
          node({
            type: 'TRANSFER_OUT',
            fromAccount: SENDER,
            fromCentrifugeId: '1',
            toCentrifugeId: '2',
            tokenAmount: '1500000000000000000',
            currencyAmount: '0',
            currencyAsset: { id: usdc.toString(), address: '0xfb18', symbol: 'USDC', decimals: 6 },
          }),
          node({
            type: 'TRANSFER_BURN',
            account: ESCROW,
            fromAccount: ESCROW,
            holderKind: 'PROTOCOL',
            tokenAmount: '1500000000000000000',
            createdAtLogIndex: 7,
          }),
          node({
            type: 'SYNC_DEPOSIT',
            tokenAmount: '2000000000000000000',
            tokenPrice: '1010000000000000000',
            currencyAmount: '2020000',
            currencyAsset: { id: usdc.toString(), address: '0xfb18', symbol: 'USDC', decimals: 6 },
          }),
        ],
        totalCount: 3,
      },
    })

    const { transactions, totalCount, pageInfo } = await shareClass.transactions()

    expect(totalCount).to.equal(3)
    expect(pageInfo.hasNextPage).to.equal(false)
    const [transfer, burn, deposit] = transactions
    expect(transfer!.from).to.equal(SENDER)
    expect(transfer!.to).to.equal(null)
    expect(transfer!.toCentrifugeId).to.equal(2)
    expect(transfer!.amount).to.be.instanceOf(Balance)
    expect(transfer!.amount.toFloat()).to.equal(1.5)
    expect(transfer!.price).to.equal(null)
    expect(transfer!.currency).to.equal(null)

    expect(burn!.holderKind).to.equal('PROTOCOL')
    expect(burn!.from).to.equal(ESCROW)
    expect(burn!.logIndex).to.equal(7)

    expect(deposit!.price).to.be.instanceOf(Price)
    expect(deposit!.price!.toFloat()).to.equal(1.01)
    expect(deposit!.currency!.id.equals(usdc)).to.equal(true)
    expect(deposit!.currency!.amount.toFloat()).to.equal(2.02)
  })

  it('says a next page exists while the rows read so far fall short of the total', async () => {
    executeGraphql.resolves({
      investorTransactions: { nodes: [node({ type: 'TRANSFER_IN', toAccount: SENDER })], totalCount: 5 },
    })

    const { pageInfo } = await shareClass.transactions({ limit: 1, offset: 2 })

    expect(pageInfo.hasNextPage).to.equal(true)
    expect(pageInfo.hasPreviousPage).to.equal(true)
  })
})
