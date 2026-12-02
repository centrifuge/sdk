import { expect } from 'chai'
import { NEVER, of, throwError } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { makeThenable } from '../utils/rx.js'
import { PoolId, type CentrifugeId } from '../utils/types.js'
import { candidatesFor } from './migrationPreCheckRead.js'
import { activeSpokesOf, migrationSpokeCandidates, unreadableSpokesOf } from './migrationSpokes.js'
import { Pool } from './Pool.js'
import { PoolNetwork } from './PoolNetwork.js'

const POOL = PoolId.from(1, 7)

type Activity = boolean | 'timeout' | Error

function setup(
  chains: Record<number, Activity>,
  record: CentrifugeId[] | Error,
  version: '3.2' | '3.3' = '3.2',
  deployed: Record<number, string[]> = {}
) {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  sinon.stub(centrifuge, '_addressBook').resolves({
    registry: { versionsForChain: (_env: string, cid: number) => deployed[cid] ?? ['3.2', '3.3'] },
  } as any)
  const pool = new Pool(centrifuge, POOL.toString())
  const networks = Object.keys(chains).map((cid) => new PoolNetwork(centrifuge, pool, Number(cid) as CentrifugeId))
  sinon.stub(pool, 'networks').returns(makeThenable(of(networks)) as any)
  for (const network of networks) {
    const activity = chains[network.centrifugeId]!
    const read = activity === 'timeout' ? NEVER : activity instanceof Error ? throwError(() => activity) : of(activity)
    sinon.stub(network, 'isActive').returns(makeThenable(read) as any)
  }
  sinon.stub(centrifuge, 'protocolContext').callsFake(() => {
    if (record instanceof Error) return makeThenable(throwError(() => record)) as any
    return makeThenable(of({ protocolVersion: version, contractAbis: {}, contracts: {} })) as any
  })
  if (!(record instanceof Error) && version === '3.2') {
    // The v3.2 hub record is read through the inputs derivation; stand in for it.
    sinon.stub(pool, 'id').value(POOL)
  }
  return { centrifuge, pool, networks }
}

describe('migrationSpokeCandidates', () => {
  afterEach(() => sinon.restore())

  it('names every chain the directory, the hub record and the migration name, each confirmed on its chain', async () => {
    const { centrifuge, pool } = setup(
      { 1: true, 2: true, 3: false, 4: 'timeout', 5: new Error('rpc down') },
      [],
      '3.3'
    )
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [2, 6 as CentrifugeId], 20)
    expect(candidates.hubRecordError).to.equal(null)
    expect(candidates.spokes.map((spoke) => [spoke.centrifugeId, spoke.activity, spoke.sources])).to.deep.equal([
      [1, 'active', ['chain']],
      [2, 'active', ['chain', 'migration']],
      [3, 'inactive', ['chain']],
      [4, 'unreadable', ['chain']],
      [5, 'unreadable', ['chain']],
      [6, 'unreadable', ['migration']],
    ])
    expect(candidates.spokes[3]!.reason).to.equal('the activity read timed out after 20 ms')
    expect(candidates.spokes[4]!.reason).to.equal('rpc down')
    expect(activeSpokesOf(candidates)).to.deep.equal([1, 2])
    expect(unreadableSpokesOf(candidates).map((spoke) => spoke.centrifugeId)).to.deep.equal([4, 5, 6])
  })

  it('names a hub record that could not be read instead of dropping its spokes silently', async () => {
    const { centrifuge, pool } = setup({ 1: true }, new Error('hub rpc down'))
    const candidates = await migrationSpokeCandidates(centrifuge, pool)
    expect(candidates.hubRecordError).to.equal('hub rpc down')
    expect(unreadableSpokesOf(candidates)).to.deep.equal([
      { centrifugeId: null, reason: "the v3.2 hub's spoke record could not be read: hub rpc down" },
    ])
  })

  it('gives the plan and the pre-check the same spoke set', async () => {
    const { centrifuge, pool } = setup({ 1: true, 2: false, 3: 'timeout' }, [], '3.3')
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [], 20)
    sinon.stub(pool, 'migration').returns(makeThenable(of(null)) as any)
    sinon.stub(pool, 'migrationSpokeCandidates').resolves(candidates)
    expect(await candidatesFor(centrifuge, pool).spokes()).to.deep.equal(activeSpokesOf(candidates))
    expect(activeSpokesOf(candidates)).to.deep.equal([1])
  })

  it('has the pre-check read the spokes only the migration names, so an unreadable one stops it', async () => {
    const { centrifuge, pool } = setup({ 1: true }, [], '3.3')
    sinon.stub(pool, 'migration').returns(makeThenable(of({ spokes: [{ centrifugeId: 6 as CentrifugeId }] })) as any)
    const read = sinon
      .stub(pool, 'migrationSpokeCandidates')
      .callsFake((ids) => migrationSpokeCandidates(centrifuge, pool, ids, 20))
    const candidates = candidatesFor(centrifuge, pool)
    expect(await candidates.spokes()).to.deep.equal([1])
    expect((await candidates.unreadableSpokes()).map((spoke) => spoke.centrifugeId)).to.deep.equal([6])
    expect(read.firstCall.args[0]).to.deep.equal([6])
  })

  it('leaves out a chain only the directory names when it deploys neither v3.2 nor the pool version', async () => {
    const { centrifuge, pool, networks } = setup(
      { 1: true, 15: new Error('its protocol version "3.2" is not deployed for centrifugeId 15') },
      [],
      '3.2',
      { 15: ['3.3'] }
    )
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [], 20)
    expect(candidates.spokes.map((spoke) => [spoke.centrifugeId, spoke.activity])).to.deep.equal([[1, 'active']])
    expect((networks[1]!.isActive as sinon.SinonStub).called).to.equal(false)
  })

  it('still stops on that chain when the migration names it', async () => {
    const { centrifuge, pool } = setup({ 1: true, 15: new Error('not deployed') }, [], '3.2', { 15: ['3.3'] })
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [15 as CentrifugeId], 20)
    const spoke = candidates.spokes.find((candidate) => candidate.centrifugeId === 15)
    expect([spoke?.activity, spoke?.reason]).to.deep.equal(['unreadable', 'not deployed'])
  })

  it('still stops on a chain that deploys v3.2 but does not answer', async () => {
    const { centrifuge, pool } = setup({ 1: true, 2: new Error('rpc down') }, [], '3.2', { 2: ['3.2', '3.3'] })
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [], 20)
    const spoke = candidates.spokes.find((candidate) => candidate.centrifugeId === 2)
    expect([spoke?.activity, spoke?.reason]).to.deep.equal(['unreadable', 'rpc down'])
  })

  it('keeps a v3.2-only chain for a v3.3 pool, whose spoke there may not have moved yet', async () => {
    const { centrifuge, pool } = setup({ 1: true, 3: true }, [], '3.3', { 3: ['3.2'] })
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [], 20)
    expect(activeSpokesOf(candidates)).to.deep.equal([1, 3])
  })

  it('leaves no chain out when the pool version cannot be read', async () => {
    const { centrifuge, pool } = setup({ 1: true, 15: new Error('not deployed') }, new Error('hub rpc down'), '3.2', {
      15: ['3.3'],
    })
    const candidates = await migrationSpokeCandidates(centrifuge, pool, [], 20)
    expect(candidates.spokes.map((spoke) => spoke.centrifugeId)).to.deep.equal([1, 15])
  })
})
