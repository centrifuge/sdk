import { ProtocolVersionResolutionError } from '@centrifuge/protocol'
import { expect } from 'chai'
import { BehaviorSubject, firstValueFrom, NEVER, of, throwError } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { makeThenable } from '../utils/rx.js'
import { PoolId, ShareClassId, type CentrifugeId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { PoolNetwork } from './PoolNetwork.js'
import { ShareClass } from './ShareClass.js'

const NOT_DEPLOYED = new ProtocolVersionResolutionError(
  'pool 1',
  'its protocol version "3.2" is not deployed for centrifugeId 15 on mainnet (registered: 3.3)'
)

function setup(deployed: Record<number, string[]> = {}, version: '3.2' | '3.3' | Error | 'timeout' = '3.2') {
  const centrifuge = new Centrifuge({ environment: 'mainnet' })
  const pool = new Pool(centrifuge, PoolId.from(1, 1).raw)
  sinon.stub(centrifuge, '_addressBook').resolves({
    registry: { versionsForChain: (_env: string, cid: number) => deployed[cid] ?? ['3.2', '3.3'] },
  } as any)
  sinon.stub(centrifuge, 'protocolContext').callsFake(() => {
    if (version === 'timeout') return makeThenable(NEVER) as any
    return makeThenable(version instanceof Error ? throwError(() => version) : of({ protocolVersion: version })) as any
  })
  return { centrifuge, pool }
}

describe('Pool._networkReadings', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('reads again on the next call while another subscriber stays on activeNetworks()', async () => {
    const { pool } = setup()
    const isActive = sinon
      .stub()
      .onFirstCall()
      .returns(throwError(() => new Error('HTTP request failed: 429')))
      .returns(of(true))
    const network = { centrifugeId: 3, isActive }
    // A live source, as the SDK's own queries are: the shared read stays open while subscribed.
    sinon.stub(pool, 'networks').returns(new BehaviorSubject([network]) as any)

    // The manage app keeps this subscribed for as long as a pool page is open.
    const standing = pool.activeNetworks().subscribe()
    try {
      await firstValueFrom(pool.activeNetworks())
      const readings = await firstValueFrom(pool._networkReadings())
      expect(readings.map(({ state }) => state)).to.deep.equal(['active'])
    } finally {
      standing.unsubscribe()
    }
  })

  it('counts a network that deploys neither v3.2 nor the pool version as inactive, without reading it', async () => {
    const { pool } = setup({ 15: ['3.3'] }, '3.2')
    const unreachable = sinon.stub().returns(throwError(() => NOT_DEPLOYED))
    const networks = [
      { centrifugeId: 2, isActive: sinon.stub().returns(of(true)) },
      { centrifugeId: 15, isActive: unreachable },
    ]
    sinon.stub(pool, 'networks').returns(of(networks) as any)

    const readings = await firstValueFrom(pool._networkReadings())
    expect(readings.map(({ network, state }) => [network.centrifugeId, state])).to.deep.equal([
      [2, 'active'],
      [15, 'inactive'],
    ])
    expect(unreachable.called).to.equal(false)
  })

  it('still reads a v3.2-only network of a v3.3 pool, whose spoke may not have onboarded', async () => {
    const { pool } = setup({ 4: ['3.2'] }, '3.3')
    sinon.stub(pool, 'networks').returns(of([{ centrifugeId: 4, isActive: sinon.stub().returns(of(true)) }]) as any)

    const readings = await firstValueFrom(pool._networkReadings())
    expect(readings.map(({ state }) => state)).to.deep.equal(['active'])
  })

  it('names a network that deploys the pool version unreadable when its read fails', async () => {
    const { pool } = setup({}, '3.2')
    const network = { centrifugeId: 2, isActive: sinon.stub().returns(throwError(() => new Error('rpc down'))) }
    sinon.stub(pool, 'networks').returns(of([network]) as any)

    const readings = await firstValueFrom(pool._networkReadings())
    expect(readings.map(({ state }) => state)).to.deep.equal(['unreadable'])
  })

  it('names the network unreadable when the pool version cannot be resolved', async () => {
    const { pool } = setup({ 15: ['3.3'] }, new Error('indexer down'))
    const network = { centrifugeId: 15, isActive: sinon.stub().returns(throwError(() => NOT_DEPLOYED)) }
    sinon.stub(pool, 'networks').returns(of([network]) as any)

    const readings = await firstValueFrom(pool._networkReadings())
    expect(readings.map(({ state }) => state)).to.deep.equal(['unreadable'])
  })

  it('reads every network when the pool version does not answer in 5 s', async () => {
    const clock = sinon.useFakeTimers()
    try {
      const { pool } = setup({ 15: ['3.3'] }, 'timeout')
      const isActive = sinon.stub().returns(of(true))
      sinon.stub(pool, 'networks').returns(of([{ centrifugeId: 15, isActive }]) as any)

      const readings = firstValueFrom(pool._networkReadings())
      await clock.tickAsync(5000)
      expect((await readings).map(({ state }) => state)).to.deep.equal(['active'])
      expect(isActive.calledOnce).to.equal(true)
    } finally {
      clock.restore()
    }
  })
})

describe('ShareClass._notifySharePriceNetworks over the bundled address book', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('resolves the notify set of a v3.2 pool while a network deploys only v3.3', async () => {
    const poolId = PoolId.from(1, 1)
    const scId = ShareClassId.from(poolId, 1)
    const centrifuge = new Centrifuge({ environment: 'mainnet' })
    sinon
      .stub(centrifuge as any, '_poolRows')
      .returns(of([{ id: poolId.toString(), protocolVersion: '3.2', migrationStatus: 'live' }]))
    const pool = new Pool(centrifuge, poolId.raw)
    const base = new PoolNetwork(centrifuge, pool, 2 as CentrifugeId)
    sinon.stub(base, 'isActive').returns(makeThenable(of(true)) as any)
    sinon.stub(base, 'details').returns(makeThenable(of({ activeShareClasses: [{ id: scId }] })) as any)
    // Linea deploys only v3.3: its activity read is the real one, which cannot resolve a v3.2 pool there.
    const linea = new PoolNetwork(centrifuge, pool, 16 as CentrifugeId)
    sinon.stub(pool, 'networks').returns(makeThenable(of([base, linea])) as any)

    const notified = await new ShareClass(centrifuge, pool, scId)._notifySharePriceNetworks()
    expect(notified).to.deep.equal([2])
  })
})
