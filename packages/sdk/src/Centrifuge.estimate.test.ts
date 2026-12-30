import { ABIS_V3_2, ABIS_V3_3, emptyMessageV3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { of } from 'rxjs'
import sinon from 'sinon'
import { Centrifuge } from './Centrifuge.js'
import { randomAddress } from './tests/utils.js'
import { MessageType, MessageTypeV3_3, messageV3_3 } from './types/transaction.js'
import { PoolId } from './utils/types.js'

const poolId = PoolId.from(1, 1)

describe('Centrifuge._estimate', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('resolves 0n for a same-chain message without reading a contract', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    // Models what MultiAdapter.estimate answers for the local chain: no
    // adapters, so 0. Without the short-circuit the zero-fee refusal fires.
    const readContract = sinon.stub().resolves(0n)

    const protocolContext = sinon
      .stub(centrifuge as any, 'protocolContext')
      .returns(of({ gasService: randomAddress(), multiAdapter: randomAddress(), contractAbis: ABIS_V3_2 } as any))
    const getClient = sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))

    const estimate = await centrifuge._estimate(1, 1, { type: MessageType.NotifyPool, poolId })

    expect(estimate).to.equal(0n)
    expect(readContract.called).to.equal(false)
    expect(protocolContext.called).to.equal(false)
    expect(getClient.called).to.equal(false)
  })

  it('still estimates via a contract read for a real crosschain route', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const readContract = sinon.stub()
    readContract.withArgs(sinon.match({ functionName: 'messageOverallGasLimit' })).resolves(100n)
    readContract.withArgs(sinon.match({ functionName: 'maxBatchGasLimit' })).resolves(500n)
    readContract.withArgs(sinon.match({ functionName: 'estimate' })).resolves(777n)

    sinon
      .stub(centrifuge as any, 'protocolContext')
      .returns(of({ gasService: randomAddress(), multiAdapter: randomAddress(), contractAbis: ABIS_V3_2 } as any))
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))

    const estimate = await centrifuge._estimate(1, 2, { type: MessageType.NotifyPool, poolId })

    expect(estimate).to.equal(1165n)
    expect(readContract.called).to.equal(true)
  })

  it('on v3.3 prices against the GasService the sending Gateway names, not the one in the book', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const gateway = randomAddress()
    const bookGasService = randomAddress()
    const liveGasService = randomAddress()
    const readContract = sinon.stub()
    readContract.withArgs(sinon.match({ address: gateway, functionName: 'messageGas' })).resolves(liveGasService)
    readContract.withArgs(sinon.match({ functionName: 'messageOverallGasLimit' })).resolves(100n)
    readContract.withArgs(sinon.match({ functionName: 'maxBatchGasLimit' })).resolves(500n)
    readContract.withArgs(sinon.match({ functionName: 'estimate' })).resolves(777n)

    sinon.stub(centrifuge as any, 'protocolContext').returns(
      of({
        gateway,
        gasService: bookGasService,
        multiAdapter: randomAddress(),
        contractAbis: ABIS_V3_3,
        protocolVersion: '3.3',
      } as any)
    )
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))

    await centrifuge._estimate(1, 2, { type: MessageType.NotifyPool, poolId })

    const gasReads = readContract
      .getCalls()
      .map((call) => call.args[0])
      .filter((args) => ['messageOverallGasLimit', 'maxBatchGasLimit'].includes(args.functionName))
    expect(gasReads).to.have.length.greaterThan(0)
    expect(gasReads.every((args) => args.address === liveGasService)).to.equal(true)
  })

  it('prices a v3.3-only message on the v3.3 stack of the sending chain, even for a pool that still resolves to v3.2', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const protocolContext = sinon.stub(centrifuge as any, 'protocolContext').callsFake((target: unknown) => {
      const asked = target as { protocolVersion?: string }
      return of({
        gasService: randomAddress(),
        multiAdapter: randomAddress(),
        contractAbis: ABIS_V3_2,
        protocolVersion: asked.protocolVersion ?? '3.2',
      } as any)
    })
    const readContract = sinon.stub().rejects(new Error('stop after the context'))
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract } as any))

    const error = await centrifuge._estimate(1, 2, [messageV3_3(MessageTypeV3_3.ManagerCallFromHub, poolId)]).then(
      () => null,
      (e: unknown) => e as Error
    )

    expect(protocolContext.firstCall.args[0]).to.deep.equal({ centrifugeId: 1, protocolVersion: '3.3' })
    expect(error?.message ?? '').to.not.contain('exists on protocol v3.3 only')
  })

  it('keeps pricing a v3.2 message against the pool it names', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const protocolContext = sinon
      .stub(centrifuge as any, 'protocolContext')
      .returns(of({ gasService: randomAddress(), multiAdapter: randomAddress(), contractAbis: ABIS_V3_2 } as any))
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract: sinon.stub().resolves(1n) } as any))

    await centrifuge._estimate(1, 2, { type: MessageType.NotifyPool, poolId }).then(
      () => undefined,
      () => undefined
    )

    expect(protocolContext.firstCall.args[0]).to.deep.equal({ poolId, centrifugeId: 1 })
  })

  it('prices an asset registration for a pool on the sending chain’s v3.3 context, which a spoke not yet onboarded does not resolve for the pool', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const protocolContext = sinon
      .stub(centrifuge as any, 'protocolContext')
      .returns(of({ gasService: randomAddress(), multiAdapter: randomAddress(), contractAbis: ABIS_V3_2 } as any))
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract: sinon.stub().resolves(1n) } as any))

    await centrifuge._estimate(2, 1, messageV3_3(MessageTypeV3_3.RegisterAsset, poolId)).then(
      () => undefined,
      () => undefined
    )

    expect(protocolContext.firstCall.args[0]).to.deep.equal({ centrifugeId: 2, protocolVersion: '3.3' })
  })

  it('keeps the estimates of two pools apart, since each pool can price on another version', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const protocolContext = sinon
      .stub(centrifuge as any, 'protocolContext')
      .returns(of({ gasService: randomAddress(), multiAdapter: randomAddress(), contractAbis: ABIS_V3_2 } as any))
    sinon.stub(centrifuge as any, 'getClient').returns(of({ readContract: sinon.stub().resolves(1n) } as any))
    const other = PoolId.from(1, 2)

    await centrifuge._estimate(2, 1, { type: MessageType.NotifyPool, poolId })
    await centrifuge._estimate(2, 1, { type: MessageType.NotifyPool, poolId: other })

    expect(protocolContext.getCalls().map((call) => call.args[0])).to.deep.equal([
      { poolId, centrifugeId: 2 },
      { poolId: other, centrifugeId: 2 },
    ])
  })

  function v3_3Route(centrifuge: Centrifuge) {
    sinon.stub(centrifuge as any, 'protocolContext').returns(
      of({
        gateway: randomAddress(),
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
    return readContract
  }

  function pricedPayload(readContract: sinon.SinonStub): string {
    const call = readContract
      .getCalls()
      .find((c) => (c.args[0] as { functionName: string }).functionName === 'messageOverallGasLimit')
    return (call!.args[0] as { args: unknown[] }).args[1] as string
  }

  it('prices a v3.3 RegisterAsset for a pool without putting the pool id in its payload', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const readContract = v3_3Route(centrifuge)

    const estimate = await centrifuge._estimate(1, 2, [messageV3_3(MessageTypeV3_3.RegisterAsset, poolId)])

    expect(estimate > 0n).to.equal(true)
    expect(pricedPayload(readContract)).to.equal(emptyMessageV3_3(MessageTypeV3_3.RegisterAsset))
  })

  it('keeps the pool id in a v3.3 SetPoolAdapters payload, which the gas service reads per pool', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    const readContract = v3_3Route(centrifuge)

    await centrifuge._estimate(1, 2, [messageV3_3(MessageTypeV3_3.SetPoolAdapters, poolId)])

    expect(pricedPayload(readContract)).to.equal(
      emptyMessageV3_3(MessageTypeV3_3.SetPoolAdapters, poolId.raw.toString())
    )
  })
})
