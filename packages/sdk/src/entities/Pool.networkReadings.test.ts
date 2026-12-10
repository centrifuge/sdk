import { expect } from 'chai'
import { BehaviorSubject, firstValueFrom, of, throwError } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { PoolId } from '../utils/types.js'
import { Pool } from './Pool.js'

describe('Pool._networkReadings', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('reads again on the next call while another subscriber stays on activeNetworks()', async () => {
    const centrifuge = new Centrifuge({ environment: 'mainnet' })
    const pool = new Pool(centrifuge, PoolId.from(1, 1).raw)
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
})
