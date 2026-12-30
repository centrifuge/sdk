import { expect } from 'chai'
import { firstValueFrom, take, toArray } from 'rxjs'
import { Centrifuge } from '../Centrifuge.js'
import { gatewaySweepsOf } from './migrationInputsRead.js'

describe('Centrifuge.migrationGatewaySweepProgress', () => {
  const progress = (readTo: bigint, status: 'reading' | 'done' | 'failed' = 'reading') => ({
    centrifugeId: 12,
    fromBlock: 40n,
    readTo,
    head: 1_000n,
    status,
  })

  it('answers the client sweeps progress so far to a subscriber that arrives after it was reported', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    gatewaySweepsOf(centrifuge).report('12:0xgateway:40', progress(500n))
    expect(await centrifuge.migrationGatewaySweepProgress()).to.deep.equal([progress(500n)])
  })

  it('keeps one entry per sweep, replaced as it advances, and leaves another client out', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const other = new Centrifuge({ environment: 'testnet' })
    const sweeps = gatewaySweepsOf(centrifuge)
    sweeps.report('12:0xgateway:40', progress(500n))
    const next = firstValueFrom(centrifuge.migrationGatewaySweepProgress().pipe(take(2), toArray()))
    sweeps.report('12:0xgateway:40', progress(1_000n, 'done'))
    expect(await next).to.deep.equal([[progress(500n)], [progress(1_000n, 'done')]])
    expect(await other.migrationGatewaySweepProgress()).to.deep.equal([])
  })
})
