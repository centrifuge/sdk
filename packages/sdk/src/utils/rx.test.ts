import { expect } from 'chai'
import { defer, delay, firstValueFrom, of, ReplaySubject, timer } from 'rxjs'
import type { Centrifuge } from '../Centrifuge.js'
import { repeatOnEvents } from './rx.js'

type FakeLog = { blockHash: string; blockNumber: bigint; transactionHash: string; logIndex: number; args: object }

const log = (block: number, logIndex = 0): FakeLog => ({
  blockHash: `0x${block.toString(16).padStart(64, '0')}`,
  blockNumber: BigInt(block),
  transactionHash: `0x${(block * 1000 + logIndex).toString(16).padStart(64, '0')}`,
  logIndex,
  args: {},
})

// The real event stream replays its last batch to each new subscriber, like this ReplaySubject.
function setup(filter?: (events: FakeLog[]) => boolean) {
  const events = new ReplaySubject<FakeLog[]>(1)
  const centrifuge = {
    config: {},
    _filteredEvents: () => events.asObservable(),
  } as unknown as Centrifuge
  let fetches = 0
  const query$ = defer(() => of(++fetches).pipe(delay(2))).pipe(
    repeatOnEvents(centrifuge, { address: '0x1', eventName: 'Transfer', filter: filter as any }, 1)
  )
  return { events, query$, fetches: () => fetches }
}

const settle = () => firstValueFrom(timer(100))

describe('repeatOnEvents', () => {
  it('refetches once for one matching batch, though the stream replays it on every resubscribe', async () => {
    const { events, query$, fetches } = setup()
    const sub = query$.subscribe()
    await settle()
    expect(fetches()).to.equal(1)

    events.next([log(10)])
    await settle()
    sub.unsubscribe()

    expect(fetches()).to.equal(2)
  })

  it('refetches again for each new batch', async () => {
    const { events, query$, fetches } = setup()
    const sub = query$.subscribe()
    await settle()

    events.next([log(10)])
    await settle()
    events.next([log(11)])
    await settle()
    events.next([log(11), log(11, 1)])
    await settle()
    sub.unsubscribe()

    expect(fetches()).to.equal(4)
  })

  it('does not refetch for a batch the caller filter rejects', async () => {
    const { events, query$, fetches } = setup(() => false)
    const sub = query$.subscribe()
    await settle()

    events.next([log(10)])
    await settle()
    sub.unsubscribe()

    expect(fetches()).to.equal(1)
  })

  it('keeps the seen batch per subscription', async () => {
    const { events, query$, fetches } = setup()
    events.next([log(10)])
    const first = query$.subscribe()
    await settle()
    const second = query$.subscribe()
    await settle()
    first.unsubscribe()
    second.unsubscribe()

    // Each subscription fetches, then acts once on the batch replayed to it.
    expect(fetches()).to.equal(4)
  })
})
