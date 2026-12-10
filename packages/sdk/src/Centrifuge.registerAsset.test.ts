import { expect } from 'chai'
import sinon from 'sinon'
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  RawContractError,
  toFunctionSelector,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { Centrifuge } from './Centrifuge.js'
import { AssetRegistrationClosedError } from './errors.js'
import { randomAddress, stubChain } from './tests/utils.js'
import { MessageType, MessageTypeV3_3, messageV3_3 } from './types/transaction.js'
import { ASSET_REGISTRATION_CLOSED_SELECTOR } from './utils/assetRegistration.js'
import { PoolId } from './utils/types.js'

const HUB = 1
const SPOKE = 2
const asset = randomAddress()
const signingAddress = randomAddress()
const newestSpoke = randomAddress()
const poolSpoke = randomAddress()

function closedRevert() {
  const reverted = new ContractFunctionRevertedError({ abi: [], data: '0x1b4a0e45', functionName: 'registerAsset' })
  return new ContractFunctionExecutionError(reverted, { abi: [], functionName: 'registerAsset' })
}

function setup(
  options: {
    // The pool's own context on the origin chain: v3.2 for a hub on v3.2 or a spoke its migration has not onboarded.
    poolVersion?: '3.2' | '3.3'
    newestVersion?: '3.2' | '3.3'
    poolContextError?: Error
    writeError?: unknown
  } = {}
) {
  const { poolVersion = '3.3', newestVersion = '3.3', poolContextError, writeError } = options
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  const writeContract = writeError ? sinon.stub().rejects(writeError) : sinon.stub().resolves('0x1')
  const protocolContext = sinon.stub(centrifuge as any, 'protocolContext').callsFake(async (target: any) => {
    if (typeof target === 'number') return { spoke: newestSpoke, protocolVersion: newestVersion, contractAbis: {} }
    if (poolContextError) throw poolContextError
    return { spoke: poolSpoke, protocolVersion: poolVersion, contractAbis: {} }
  })
  const estimate = sinon.stub(centrifuge as any, '_estimate').resolves(42n)
  const context = (isBatching = false) => ({
    isBatching,
    signingAddress,
    walletClient: { writeContract },
    publicClient: {
      getCode: async () => undefined,
      waitForTransactionReceipt: async () => ({ status: 'success' }),
    },
  })
  const drain = async (steps: AsyncGenerator<unknown>) => {
    while (!(await steps.next()).done) {
      /* drain the statuses */
    }
  }
  sinon.stub(centrifuge as any, '_transact').callsFake((run: any) => drain(run(context())))
  return { centrifuge, writeContract, protocolContext, estimate, context, drain }
}

async function failure(promise: PromiseLike<unknown>) {
  return Promise.resolve(promise).then(
    () => null,
    (e: unknown) => e as Error
  )
}

describe('Centrifuge.registerAsset', () => {
  afterEach(() => {
    sinon.restore()
  })

  it('registers a v3.3 pool’s asset on the Spoke of its own v3.3 context on the origin chain, priced as a v3.3 message', async () => {
    const s = setup()
    const poolId = PoolId.from(HUB, 7)

    await s.centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId })

    expect(s.protocolContext.calledOnceWithExactly({ poolId, centrifugeId: SPOKE })).to.equal(true)
    expect(s.estimate.calledOnceWithExactly(SPOKE, HUB, messageV3_3(MessageTypeV3_3.RegisterAsset, poolId))).to.equal(
      true
    )
    expect(
      s.writeContract.calledOnceWith(
        sinon.match({
          address: poolSpoke,
          functionName: 'registerAsset',
          args: [HUB, asset, 0n, signingAddress],
          value: 42n,
        })
      )
    ).to.equal(true)
  })

  it('refuses a pool not on v3.3 on the origin chain before pricing or signing, whether its hub is on v3.2 or the chain is not onboarded yet', async () => {
    const s = setup({ poolVersion: '3.2' })
    const poolId = PoolId.from(HUB, 7)

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId }))

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect((error as AssetRegistrationClosedError).reason).to.equal('poolNotOnV3_3')
    expect((error as AssetRegistrationClosedError).poolId).to.equal(poolId.toString())
    expect((error as AssetRegistrationClosedError).centrifugeId).to.equal(SPOKE)
    expect(error?.message).to.contain('Migrate the pool, or finish its migration')
    expect(s.estimate.called).to.equal(false)
    expect(s.writeContract.called).to.equal(false)
  })

  it('refuses a pool not on v3.3 in a batch too, before anything is captured', async () => {
    const s = setup({ poolVersion: '3.2' })
    const poolId = PoolId.from(HUB, 7)

    const error = await failure(
      s.drain(s.centrifuge._registerAsset(s.context(true) as any, SPOKE, HUB, asset, 0, poolId))
    )

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect(s.writeContract.called).to.equal(false)
  })

  it('gives the same message to a caller that constructs the error, so an app refusing early reads the SDK’s text', () => {
    const poolId = PoolId.from(HUB, 7)

    const error = new AssetRegistrationClosedError({ reason: 'poolNotOnV3_3', centrifugeId: SPOKE, poolId })

    expect(error.message).to.equal(
      `Pool ${poolId} is not on protocol v3.3 on centrifugeId ${SPOKE}, and asset registration on v3.2 closed when that chain launched v3.3. Migrate the pool, or finish its migration onto that chain, then register the asset.`
    )
  })

  it('names a pool-less v3.2 write that reverts AssetRegistrationClosed, which the v3.2 Spoke’s ABI cannot decode', async () => {
    const s = setup({ newestVersion: '3.2', writeError: closedRevert() })

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset))

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect((error as AssetRegistrationClosedError).reason).to.equal('closedOnV3_2')
    expect((error as AssetRegistrationClosedError).poolId).to.equal(undefined)
  })

  it('names the closed registration when the node returns only the raw revert data', async () => {
    const s = setup({ newestVersion: '3.2', writeError: new RawContractError({ data: '0x1b4a0e45' }) })

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset))

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect(error?.message).to.contain('Asset registration on protocol v3.2 closed')
  })

  it('leaves the same selector from a v3.3 write unmapped, since only the v3.2 Spoke closed registration', async () => {
    const revert = closedRevert()
    const s = setup({ writeError: revert })

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId: PoolId.from(HUB, 7) }))

    expect(error).to.equal(revert)
  })

  it('passes any other write failure through unchanged', async () => {
    const other = new RawContractError({ data: '0xdeadbeef' })
    const s = setup({ writeError: other })

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset))

    expect(error).to.equal(other)
  })

  it('refuses before signing when the pool’s context on the origin chain cannot be resolved', async () => {
    const unresolved = new Error('the pool reads 3.3 but its migration could not be read')
    const s = setup({ poolContextError: unresolved })

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId: PoolId.from(HUB, 7) }))

    expect(error).to.equal(unresolved)
    expect(s.writeContract.called).to.equal(false)
  })

  it('registers on the chain’s newest Spoke when no pool is given', async () => {
    const s = setup()

    await s.centrifuge.registerAsset(SPOKE, HUB, asset)

    expect(s.protocolContext.calledOnceWithExactly(SPOKE)).to.equal(true)
    expect(s.estimate.calledOnceWithExactly(SPOKE, HUB, MessageType.RegisterAsset)).to.equal(true)
    expect(s.writeContract.calledOnceWith(sinon.match({ address: newestSpoke }))).to.equal(true)
  })

  it('refuses before signing when the pool’s hub is not the chain the asset is registered on', async () => {
    const s = setup()
    const poolId = PoolId.from(3, 7)

    const error = await failure(s.centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId }))

    expect(error?.message).to.contain('has its hub on centrifugeId 3')
    expect(s.writeContract.called).to.equal(false)
  })
})

describe('Centrifuge.registerAsset through the real build and batch paths', () => {
  afterEach(() => {
    sinon.restore()
  })

  function realPaths() {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    stubChain(centrifuge)
    sinon.stub(centrifuge as any, 'protocolContext').callsFake(async () => ({
      spoke: poolSpoke,
      protocolVersion: '3.2',
      contractAbis: {},
    }))
    const estimate = sinon.stub(centrifuge as any, '_estimate').resolves(42n)
    return { centrifuge, estimate }
  }

  it('refuses a pool not on v3.3 in buildOnly, before pricing', async () => {
    const { centrifuge, estimate } = realPaths()
    const poolId = PoolId.from(HUB, 7)

    const error = await failure(
      centrifuge.buildOnly(centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId }), { fromAddress: signingAddress })
    )

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect((error as AssetRegistrationClosedError).reason).to.equal('poolNotOnV3_3')
    expect(estimate.called).to.equal(false)
  })

  it('refuses a pool not on v3.3 inside batchTransactions, before pricing', async () => {
    const { centrifuge, estimate } = realPaths()
    centrifuge.setSigner(privateKeyToAccount(`0x${'ab'.repeat(32)}`))
    const poolId = PoolId.from(HUB, 7)
    const register = () => centrifuge.registerAsset(SPOKE, HUB, asset, 0, { poolId })

    const error = await failure(
      centrifuge.buildOnly(centrifuge.batchTransactions('Register assets', [register(), register()]), {
        fromAddress: signingAddress,
      })
    )

    expect(error).to.be.instanceOf(AssetRegistrationClosedError)
    expect((error as AssetRegistrationClosedError).reason).to.equal('poolNotOnV3_3')
    expect(estimate.called).to.equal(false)
  })
})

describe('ASSET_REGISTRATION_CLOSED_SELECTOR', () => {
  it('is the selector of AssetRegistrationClosed(), which the v3.2 Spoke’s ABI does not name', () => {
    expect(ASSET_REGISTRATION_CLOSED_SELECTOR).to.equal(toFunctionSelector('AssetRegistrationClosed()'))
  })
})
