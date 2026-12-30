import { ABIS_V3_2, ABIS_V3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { of } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { randomAddress } from '../tests/utils.js'
import { MessageTypeV3_3 } from '../types/transaction.js'
import { PoolId } from '../utils/types.js'
import type { Pool } from './Pool.js'
import { LiveDriver } from './migrationPlanRead.js'

const GATEWAY = randomAddress()

describe('LiveDriver.quote', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('quotes a ramp asset registration on a remote spoke instead of refusing its pool id', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    sinon.stub(centrifuge as any, 'protocolContext').returns(
      of({
        gateway: GATEWAY,
        multiAdapter: randomAddress(),
        contractAbis: ABIS_V3_2,
        protocolVersion: '3.3',
      } as any)
    )
    const readContract = sinon.stub()
    readContract.withArgs(sinon.match({ functionName: 'messageGas' })).resolves(randomAddress())
    readContract.withArgs(sinon.match({ functionName: 'messageOverallGasLimit' })).resolves(100n)
    readContract.withArgs(sinon.match({ functionName: 'maxBatchGasLimit' })).resolves(500n)
    readContract.withArgs(sinon.match({ functionName: 'estimate' })).resolves(777n)
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))
    const pool = { id: PoolId.from(1, 1) } as unknown as Pool
    const driver = new LiveDriver(centrifuge, pool, null, randomAddress(), {} as any)

    const value = await driver.quote(2, [1], MessageTypeV3_3.RegisterAsset)

    expect(value > 0n).to.equal(true)
  })
})

describe('LiveDriver.ceiling', () => {
  afterEach(() => {
    sinon.restore()
  })

  it("reads maxBatchGasLimit from the GasService the hub's Gateway names, not the book's", async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const gateway = randomAddress()
    const liveGasService = randomAddress()
    sinon.stub(centrifuge as any, 'protocolContext').returns(
      of({ gateway, gasService: randomAddress(), contractAbis: ABIS_V3_3, protocolVersion: '3.3' } as any)
    )
    const readContract = sinon.stub()
    readContract.withArgs(sinon.match({ address: gateway, functionName: 'messageGas' })).resolves(liveGasService)
    readContract
      .withArgs(sinon.match({ address: liveGasService, functionName: 'maxBatchGasLimit' }))
      .resolves(9_000_000n)
    const getBlock = sinon.stub().resolves({ gasLimit: 30_000_000n })
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract, getBlock } as any))
    const pool = { id: PoolId.from(1, 1) } as unknown as Pool
    const driver = new LiveDriver(centrifuge, pool, null, randomAddress(), {} as any)

    const ceiling = await driver.ceiling(1)

    expect(ceiling.configured).to.equal(9_000_000n)
  })
})

describe('LiveDriver.pricedClasses', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('reads a class again after a failed read instead of failing it for the rest of the plan', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const shareClassManager = randomAddress()
    sinon.stub(centrifuge as any, 'protocolContext').returns(of({ shareClassManager, protocolVersion: '3.3' } as any))
    const readContract = sinon.stub()
    readContract.onFirstCall().rejects(new Error('rpc timeout'))
    readContract.resolves([1n, 1_700_000_000n])
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))
    const pool = { id: PoolId.from(1, 1) } as unknown as Pool
    const driver = new LiveDriver(centrifuge, pool, null, randomAddress(), {} as any)
    const scId = '0x00010000000000010000000000000001'

    let failure: unknown
    await driver.pricedClasses([scId]).catch((error) => (failure = error))
    const priced = await driver.pricedClasses([scId])

    expect((failure as Error).message).to.equal('rpc timeout')
    expect(priced).to.deep.equal([scId])
    expect(readContract.callCount).to.equal(2)
  })
})
