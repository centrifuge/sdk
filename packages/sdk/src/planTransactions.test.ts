import { expect } from 'chai'
import { of, switchMap } from 'rxjs'
import sinon from 'sinon'
import { encodeFunctionData } from 'viem'
import { Centrifuge } from './Centrifuge.js'
import { HUB, pool33Id, scId33, SPOKE, who } from './tests/hubGroup.js'
import { adapter, deployRig, FIRST_DEPLOYMENT, hubAbi, rig, SEPOLIA, SIGNER } from './tests/hubPolicyRig.js'
import { Pool } from './entities/Pool.js'
import type { HexString } from './types/index.js'
import { doTransaction } from './utils/transaction.js'

const managerCall = encodeFunctionData({
  abi: hubAbi,
  functionName: 'updateHubManager',
  args: [pool33Id.raw, who, true],
})
const setAdaptersCall = encodeFunctionData({
  abi: hubAbi,
  functionName: 'setAdapters',
  args: [pool33Id.raw, SPOKE, [adapter], [`0x${'11'.repeat(32)}` as HexString], 1, SIGNER],
})

async function rejectionOf(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a rejection')
}

describe('Centrifuge.planTransactions', () => {
  afterEach(() => sinon.restore())

  it('lists the one transaction of a group without setAdapters, and signs nothing', async () => {
    const subject = rig()
    const pool = new Pool(subject.centrifuge, pool33Id)

    const plan = await subject.centrifuge.planTransactions(pool.executeAuthorizations([managerCall]), {
      fromAddress: SIGNER,
    })

    expect(plan).to.deep.equal([{ title: 'Execute authorizations', centrifugeId: HUB, chainId: SEPOLIA }])
    expect(subject.sent).to.have.length(0)
  })

  it('lists a setAdapters call first, in a transaction of its own, then the rest of the group', async () => {
    const subject = rig({}, [adapter])
    const pool = new Pool(subject.centrifuge, pool33Id)

    const plan = await subject.centrifuge.planTransactions(pool.executeAuthorizations([managerCall, setAdaptersCall]), {
      fromAddress: SIGNER,
    })

    expect(plan.map((tx) => tx.title)).to.deep.equal(['Set pool adapters', 'Execute authorizations'])
    expect(subject.sent).to.have.length(0)
  })

  it('lists as many transactions as the write then sends, and leaves the write to be signed as usual', async () => {
    const subject = deployRig(FIRST_DEPLOYMENT, { wired: false })
    const deploy = subject.network.deploy([{ id: scId33, hook: who }], [])

    const plan = await subject.centrifuge.planTransactions(deploy, { fromAddress: SIGNER })
    expect(subject.sent).to.have.length(0)
    await deploy

    expect(plan.map((tx) => tx.centrifugeId)).to.deep.equal([HUB, HUB])
    expect(subject.sent).to.have.length(plan.length)
  })

  it('refuses a write that reads a planned transaction’s receipt, with nothing sent', async () => {
    const subject = rig()
    const tx = subject.centrifuge._transact(async function* (ctx) {
      const first = yield* doTransaction('First', ctx, async () => `0x${'00'.repeat(32)}` as HexString)
      if (first.receipt.status === 'success') yield* doTransaction('Second', ctx, async () => first.hash)
    }, HUB)

    const error = await rejectionOf(subject.centrifuge.planTransactions(tx))

    expect(error.message).to.match(/"First" is planned, not sent/)
    expect(subject.sent).to.have.length(0)
  })

  it('refuses a write that signs outside a planned send', async () => {
    const subject = rig()
    const tx = subject.centrifuge._transact(async function* (ctx) {
      yield* doTransaction('Planned', ctx, async () => `0x${'00'.repeat(32)}` as HexString)
      await ctx.walletClient.signMessage({ message: 'hello' })
    }, HUB)

    const error = await rejectionOf(subject.centrifuge.planTransactions(tx))

    expect(error.message).to.match(/Cannot access `walletClient` while planning/)
  })

  it('plans a transaction the write returns, as the write sends it', async () => {
    const subject = rig()
    const { centrifuge } = subject
    const tx = centrifuge._transact(
      () =>
        centrifuge._transact(async function* (inner) {
          yield* doTransaction('Inner', inner, () => inner.walletClient.sendTransaction({ to: SIGNER } as any))
        }, SPOKE),
      HUB
    )

    const plan = await centrifuge.planTransactions(tx)

    expect(plan.map(({ title, centrifugeId }) => ({ title, centrifugeId }))).to.deep.equal([
      { title: 'Inner', centrifugeId: SPOKE },
    ])
    expect(subject.sent).to.have.length(0)
  })

  it('stops a transaction started deeper inside the write, without the planning mark, before it reaches the wallet', async () => {
    const subject = rig()
    const { centrifuge } = subject
    const tx = centrifuge._transact(
      () =>
        of(null).pipe(
          switchMap(() =>
            centrifuge._transact(async function* (inner) {
              yield* doTransaction('Inner', inner, () => inner.walletClient.sendTransaction({ to: SIGNER } as any))
            }, HUB)
          )
        ),
      HUB
    )

    const error = await rejectionOf(centrifuge.planTransactions(tx))

    expect(error.message).to.match(/"Inner" would ask the wallet/)
    expect(subject.sent).to.have.length(0)
  })

  it('refuses with an injected txStrategy, which may prepare the write elsewhere', async () => {
    const centrifuge = new Centrifuge({ environment: 'testnet', txStrategy: { transaction: () => null } as any })
    const pool = new Pool(centrifuge, pool33Id)

    const error = await rejectionOf(centrifuge.planTransactions(pool.executeAuthorizations([managerCall])))

    expect(error.message).to.match(/injected txStrategy/)
  })
})
