import type { InvestorTransactionType, PageInfo, TokenTransactionsPage } from '@centrifuge/queries/core'
import type { HexString } from '../types/index.js'
import { Balance, Price } from '../utils/BigInt.js'
import { AssetId, type CentrifugeId } from '../utils/types.js'

export type TokenTransactionType = InvestorTransactionType

/**
 * One row of a share class's token transactions.
 *
 * A transfer between two investors is two rows, `TRANSFER_OUT` on the sender and `TRANSFER_IN` on the receiver, with
 * the same `txHash` and `logIndex`; on a same-chain transfer each row names only its own holder, so the counterparty
 * is on the other row. A cross-chain transfer sets `from` and `to` on both rows. The indexer writes investor legs only:
 * a mint (`TRANSFER_MINT`) or burn (`TRANSFER_BURN`) is one row held by the escrow (`holderKind: 'PROTOCOL'`) when the
 * hub issues or revokes for an order, and a claim from the escrow is the investor's `TRANSFER_IN` with no escrow row.
 * The indexer decodes `account` and `to` wrongly on a few old rows, so an address can be wrong; such a row is still
 * listed.
 */
export interface TokenTransaction {
  type: TokenTransactionType
  /** The holder the row is about. */
  account: HexString
  /** The row's own holder on `TRANSFER_OUT` and `TRANSFER_BURN`; also set on both rows of a cross-chain transfer. */
  from: HexString | null
  /** The row's own holder on `TRANSFER_IN` and `TRANSFER_MINT`; also set on both rows of a cross-chain transfer. */
  to: HexString | null
  fromCentrifugeId: CentrifugeId | null
  toCentrifugeId: CentrifugeId | null
  holderKind: 'INVESTOR' | 'PROTOCOL'
  centrifugeId: CentrifugeId
  epochIndex: number | null
  /** The shares moved, in the share class's decimals. */
  amount: Balance
  /** The price per share of an order row, absent on a transfer. */
  price: Price | null
  /** The asset side of an order row, absent on a transfer. */
  currency: { id: AssetId; address: HexString; symbol: string; amount: Balance } | null
  txHash: HexString
  logIndex: number
  createdAt: string
}

export interface TokenTransactions {
  transactions: TokenTransaction[]
  totalCount: number
  pageInfo: PageInfo
}

/** Shares are 18 decimals on every network; the row's token carries them when the indexer joined it. */
const SHARE_DECIMALS = 18

/** Transfers, mints and burns move shares only; the indexer can still leave an asset on such a row. */
const isTransfer = (type: TokenTransactionType) => type.startsWith('TRANSFER_')

export function toTokenTransactions(page: TokenTransactionsPage, offset: number): TokenTransactions {
  const transactions = page.items.map((row): TokenTransaction => {
    const shareDecimals = row.token ? Number(row.token.decimals) : SHARE_DECIMALS
    const currency =
      !isTransfer(row.type) && row.currencyAsset && row.currencyAmount !== null
        ? {
            id: new AssetId(row.currencyAsset.id),
            address: row.currencyAsset.address as HexString,
            symbol: row.currencyAsset.symbol,
            amount: new Balance(row.currencyAmount, row.currencyAsset.decimals),
          }
        : null
    return {
      type: row.type,
      account: row.account,
      from: row.fromAccount,
      to: row.toAccount,
      fromCentrifugeId: row.fromCentrifugeId === null ? null : Number(row.fromCentrifugeId),
      toCentrifugeId: row.toCentrifugeId === null ? null : Number(row.toCentrifugeId),
      holderKind: row.holderKind,
      centrifugeId: Number(row.centrifugeId),
      epochIndex: row.epochIndex,
      amount: new Balance(row.tokenAmount ?? 0n, shareDecimals),
      price: currency && row.tokenPrice !== null ? new Price(row.tokenPrice) : null,
      currency,
      txHash: row.txHash,
      logIndex: row.logIndex,
      createdAt: row.createdAt,
    }
  })
  return {
    transactions,
    totalCount: page.totalCount,
    pageInfo: {
      hasNextPage: offset + transactions.length < page.totalCount,
      hasPreviousPage: offset > 0,
      startCursor: null,
      endCursor: null,
    },
  }
}
