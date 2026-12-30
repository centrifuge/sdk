import { combineLatest, map, switchMap } from 'rxjs'
import { Centrifuge } from '../../Centrifuge.js'
import { HexString } from '../../types/index.js'
import { Balance, Price } from '../../utils/BigInt.js'
import { ShareClassId } from '../../utils/types.js'
import { Entity } from '../Entity.js'
import { Pool } from '../Pool.js'
import { PoolReports } from './PoolReports.js'
import { DataReportFilter } from './types.js'
import { applyGrouping, snapshotDay } from './utils.js'

export type SharePricesReport = {
  timestamp: string
  shareClasses: Record<
    HexString,
    {
      price: Price
      totalIssuance: Balance
    }
  >
}[]

export type SharePricesReportFilter = DataReportFilter & {
  shareClassId?: ShareClassId
}

/** The catalogue's page ceiling. */
const PAGE = 1000
/** A guard against a source that ignores `offset` and answers the same full page forever. */
const MAX_ROWS = 1_000_000

type SharePriceData = {
  tokenInstanceSnapshots: {
    items: {
      tokenId: HexString
      timestamp: string
      totalIssuance: string
      tokenPrice: string
      triggerChainId: string
    }[]
  }
}

export class PoolSharePricesReport extends Entity {
  public pool: Pool
  constructor(
    centrifuge: Centrifuge,
    public poolReports: PoolReports
  ) {
    super(centrifuge, ['poolSharePricesReport', poolReports.pool.id.toString()])
    this.pool = poolReports.pool
  }

  /**
   * Get the share prices report for a pool.
   *
   * With no `limit`, the report covers every snapshot between `from` and `to` (milliseconds since the epoch, both
   * inclusive, either optional), read page by page; a `from` after `to` is refused. A `limit` (at most 1000) reads
   * only the newest `limit` snapshot rows, one per share class, network and day.
   * @param filter - The filter for the report.
   * @returns The share prices report.
   */
  report(filter: SharePricesReportFilter = {}) {
    const { from, to, groupBy, limit, shareClassId } = filter
    const keys = [from, to, groupBy, limit, shareClassId].map((value) => value?.toString())
    return this._query(['report', ...keys], () =>
      combineLatest([this.pool._shareClassIds(), this.pool.decimals()]).pipe(
        switchMap(([shareClassIds, poolDecimals]) => {
          const vars = {
            tokenIds: shareClassIds
              .filter((id) => !filter.shareClassId || filter.shareClassId.equals(id))
              .map((id) => id.toString()),
            ...(from !== undefined ? { from: new Date(from).toISOString() } : {}),
            ...(to !== undefined ? { to: new Date(to).toISOString() } : {}),
          }
          return this._root
            ._queryData<SharePriceData>(
              'sharePricesReport',
              { ...vars, limit: limit ?? PAGE, offset: 0 },
              undefined,
              60 * 60 * 1000
            )
            .pipe(
              switchMap((first) => (limit !== undefined ? [first] : this._readLaterPages(vars, first))),
              map((data) => this._process(data, filter, poolDecimals))
            )
        })
      )
    )
  }

  /**
   * The pages after a full first page, read whenever the first page is fetched rather than cached and polled on
   * their own: a later page polled apart from the first would page over a different set of rows. Every network of
   * a day shares one timestamp, so offset paging holds only on a total order, and every transport breaks that tie on
   * the row's key: public-api with `PRIMARY_KEY_ASC`, the REST endpoint in its SQL, and api-v3 because Ponder
   * appends the table's primary key to any `orderBy`. Rows written between two reads then land at or near the
   * newest end and only push rows onto the next page, so a row can repeat but not go missing, and `_process` keeps
   * one row per day, share class and network, so a repeat is not counted twice.
   */
  private async _readLaterPages(vars: Record<string, unknown>, first: SharePriceData): Promise<SharePriceData> {
    const items = [...first.tokenInstanceSnapshots.items]
    let page = first.tokenInstanceSnapshots.items
    for (let offset = PAGE; page.length >= PAGE; offset += PAGE) {
      if (offset >= MAX_ROWS) {
        throw new Error(`The share prices report read ${MAX_ROWS} snapshot rows and more remain; refusing to read on.`)
      }
      const next = await this._root._queryDataOnce<SharePriceData>('sharePricesReport', {
        ...vars,
        limit: PAGE,
        offset,
      })
      page = next.tokenInstanceSnapshots.items
      items.push(...page)
    }
    return { tokenInstanceSnapshots: { items } }
  }

  /** @internal */
  _process(
    data: SharePriceData,
    filter: Pick<SharePricesReportFilter, 'groupBy'>,
    poolDecimals: number
  ): SharePricesReport {
    // Snapshots are emitted per (tokenId, triggerChainId, period). The indexer
    // sometimes returns multiple rows for the same (date, tokenId, chain) — e.g.
    // when the same period boundary triggers on more than one block. Dedupe to
    // one row per (date, tokenId, chain) by keeping the largest issuance, then
    // sum across chains for the (date, tokenId) total.
    const perChain: Record<string, Record<HexString, Record<string, { issuance: bigint; price: bigint }>>> = {}

    data.tokenInstanceSnapshots.items.forEach((item) => {
      // Both transports' timestamp spellings; see `snapshotDay`. The rows
      // arrive as api-v3's millisecond epoch on the graphql adapter and as
      // ISO-8601 UTC from the backend's NAV endpoint, and neither may be bucketed by
      // guess.
      const date = snapshotDay(item.timestamp, 'sharePricesReport')
      const issuance = BigInt(item.totalIssuance)
      const price = BigInt(item.tokenPrice)

      const byTokenId = (perChain[date] ??= {})
      const byChain = (byTokenId[item.tokenId] ??= {})
      const existing = byChain[item.triggerChainId]

      if (!existing || issuance > existing.issuance) {
        byChain[item.triggerChainId] = { issuance, price }
      }
    })

    const items = Object.entries(perChain).map(([date, byTokenId]) => {
      const shareClasses: SharePricesReport[number]['shareClasses'] = {}

      Object.entries(byTokenId).forEach(([tokenId, byChain]) => {
        let totalIssuance = 0n
        let priceSourceIssuance = -1n
        let price = 0n

        Object.values(byChain).forEach((row) => {
          totalIssuance += row.issuance
          // Prefer the price from the chain with the largest issuance — stale
          // chains may report 0 issuance with an outdated price.
          if (row.issuance > priceSourceIssuance) {
            priceSourceIssuance = row.issuance
            price = row.price
          }
        })

        shareClasses[tokenId as HexString] = {
          price: new Price(price),
          totalIssuance: new Balance(totalIssuance, poolDecimals),
        }
      })

      return {
        timestamp: new Date(date).toISOString(),
        shareClasses,
      }
    })

    return applyGrouping(items, filter.groupBy ?? 'day', 'latest').sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    )
  }
}
