import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'
import { of } from 'rxjs'
import sinon from 'sinon'
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  type Abi,
  type Hex,
} from 'viem'
import { baseSepolia } from 'viem/chains'
import { ABIS_V3_3, resolveProtocolContext } from '@centrifuge/protocol'
import { Centrifuge } from '../Centrifuge.js'
import { stubMigrationRows } from '../tests/utils.js'
import type { HexString } from '../types/index.js'
import { makeThenable } from '../utils/rx.js'
import { PoolId, ShareClassId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { ShareClass } from './ShareClass.js'

// A hook manager calls the share token's hook on one network directly: one transaction to the hook, no hub message,
// no hub policy. Built against the bundled testnet registry with a faked chain.

const HUB = 1
const SPOKE = 2
const CHAIN_ID = baseSepolia.id
const poolId = PoolId.from(HUB, 33)
const scId = ShareClassId.from(poolId, 1)
const signer = '0x6bcb240d3e1f1c4321ecaffdacb45691dc03be5d' as HexString
const investor = '0x19f46D8130e610C6C0f0116EA40Fb781dEFaDE93' as HexString
const SHARE = '0x2222222222222222222222222222222222222222' as HexString
const HOOK = '0x7777777777777777777777777777777777777777' as HexString
const NOW = 1_800_000_000
const SPOKE_REGISTRY = resolveProtocolContext(poolId.raw.toString(), '3.3', {
  environment: 'testnet',
  centrifugeId: SPOKE,
}).addresses.spokeRegistry as HexString

const thenable = <T>(value: T) => makeThenable(of(value))

type ChainState = {
  share?: HexString
  hook?: HexString
  /** `manager(token, signer)`; `'reverts'` for a hook without the view, `'fails'` for an RPC error. */
  manager?: boolean | 'reverts' | 'fails'
  ward?: boolean
}

type Read = { address: string; functionName: string; args?: readonly unknown[] }
type Sent = { to: string; data: Hex; value: bigint }
type Batched = { contract: HexString; data: HexString[]; messages?: unknown; policy?: unknown; policies?: unknown }

function revert(functionName: string, args: readonly unknown[]) {
  const abi = ABIS_V3_3.RestrictionManager as Abi
  return new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi, functionName }), {
    abi,
    functionName,
    args,
    contractAddress: HOOK,
  })
}

function setup(state: ChainState = {}, { batching = false }: { batching?: boolean } = {}) {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  sinon
    .stub(centrifuge as any, '_poolRows')
    .returns(of([{ id: poolId.toString(), protocolVersion: '3.3', migrationStatus: 'live' }]))
  stubMigrationRows(centrifuge)
  sinon.stub(centrifuge, '_migrationGate').resolves()
  const reads: Read[] = []
  const readContract = async (read: Read) => {
    reads.push(read)
    switch (read.functionName) {
      case 'shareToken':
        return state.share ?? SHARE
      case 'hook':
        return state.hook ?? HOOK
      case 'manager':
        if (state.manager === 'reverts') throw revert('manager', read.args ?? [])
        if (state.manager === 'fails') throw new Error('rpc unavailable')
        return state.manager ?? true
      case 'wards':
        return state.ward ? 1n : 0n
      default:
        throw new Error(`unexpected read ${read.functionName}`)
    }
  }
  const client = { readContract, getBlock: async () => ({ number: 500n, timestamp: BigInt(NOW) }) }
  sinon.stub(centrifuge, 'getClient').returns(thenable(client) as any)
  sinon.stub(centrifuge, 'getChainConfig').returns(thenable(baseSepolia) as any)
  sinon.stub(centrifuge as any, '_idToChain').callsFake(() => thenable(CHAIN_ID))
  // Neither is reached without a message or a policy; a call to either fails the test.
  const estimate = sinon.stub(centrifuge, '_estimate').throws(new Error('a message was priced'))
  const classify = sinon.stub(centrifuge, '_classifyHubCalls').rejects(new Error('a hub policy was judged'))

  const sent: Sent[] = []
  const batched: Batched[] = []
  const transact = sinon.stub(centrifuge, '_transact').callsFake(((callback: any, centrifugeId: number) =>
    (async () => {
      const generator = callback({
        isBatching: batching,
        signingAddress: signer,
        centrifugeId,
        walletClient: {
          getChainId: async () => CHAIN_ID,
          sendTransaction: async ({ to, data, value }: any) => {
            sent.push({ to: to.toLowerCase(), data, value })
            return `0x${'11'.repeat(32)}`
          },
        },
        publicClient: {
          ...client,
          getCode: async () => undefined,
          waitForTransactionReceipt: async () => ({ status: 'success', logs: [] }),
        },
        root: centrifuge,
      })
      for (let step = await generator.next(); !step.done; step = await generator.next()) {
        if (step.value && 'contract' in step.value) batched.push(step.value)
      }
    })()) as any)
  // An entity binds `_transact` when it is built, so it is stubbed first.
  const shareClass = new ShareClass(centrifuge, new Pool(centrifuge, poolId), scId.raw)
  return { centrifuge, shareClass, reads, sent, batched, transact, estimate, classify }
}

const decode = (data: Hex) => decodeFunctionData({ abi: ABIS_V3_3.RestrictionManager, data })

async function rejection(promise: PromiseLike<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a refusal')
}

const VALID_UNTIL = NOW + 86_400
const methods = [
  {
    name: 'updateMemberAsHookManager',
    run: (shareClass: ShareClass) => shareClass.updateMemberAsHookManager(investor, VALID_UNTIL, SPOKE),
    functionName: 'updateMember',
    args: [SHARE, investor, BigInt(VALID_UNTIL)],
  },
  {
    name: 'freezeMemberAsHookManager',
    run: (shareClass: ShareClass) => shareClass.freezeMemberAsHookManager(investor, SPOKE),
    functionName: 'freeze',
    args: [SHARE, investor],
  },
  {
    name: 'unfreezeMemberAsHookManager',
    run: (shareClass: ShareClass) => shareClass.unfreezeMemberAsHookManager(investor, SPOKE),
    functionName: 'unfreeze',
    args: [SHARE, investor],
  },
] as const

describe('ShareClass member writes AsHookManager', () => {
  let clock: sinon.SinonFakeTimers
  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] })
  })
  afterEach(() => {
    clock.restore()
    sinon.restore()
  })

  for (const method of methods) {
    describe(method.name, () => {
      it('signs one transaction to the hook on the named network, with calldata decoding to its arguments', async () => {
        const { shareClass, sent, transact, estimate, classify } = setup()
        await method.run(shareClass)

        expect(transact.firstCall.args[1], 'sent on the named network').to.equal(SPOKE)
        expect(sent).to.have.length(1)
        expect(sent[0]!.to).to.equal(HOOK)
        expect(sent[0]!.value, 'no message fee').to.equal(0n)
        const decoded = decode(sent[0]!.data)
        expect(decoded.functionName).to.equal(method.functionName)
        expect(decoded.args).to.deep.equal(method.args)
        expect(estimate.called, 'no message priced').to.equal(false)
        expect(classify.called, 'no hub policy judged').to.equal(false)
      })

      it('carries no message and no policy in a batch', async () => {
        const { shareClass, batched, sent } = setup({}, { batching: true })
        await method.run(shareClass)

        expect(sent).to.deep.equal([])
        expect(batched).to.have.length(1)
        const [call] = batched
        expect(call!.contract).to.equal(HOOK)
        expect(call!.data).to.have.length(1)
        expect(decode(call!.data[0]!).functionName).to.equal(method.functionName)
        expect(call!.messages).to.equal(undefined)
        expect(call!).to.not.have.property('policy')
        expect(call!).to.not.have.property('policies')
      })

      it('builds the same call with buildOnly, with no messages', async () => {
        const { centrifuge, shareClass } = setupForBuild()
        const built = await centrifuge.buildOnly(method.run(shareClass), { fromAddress: signer })
        expect(built.centrifugeId).to.equal(SPOKE)
        expect(built.to.toLowerCase()).to.equal(HOOK)
        expect(built.value).to.equal(0n)
        expect(built.messages).to.equal(undefined)
        expect(decode(built.data).args).to.deep.equal(method.args)
      })

      it('refuses a signer that is neither a hook manager nor a ward, before signing', async () => {
        const { shareClass, sent, batched } = setup({ manager: false, ward: false })
        const error = await rejection(method.run(shareClass))

        expect(error.message).to.include('neither a hook manager').and.include(signer)
        expect(sent).to.deep.equal([])
        expect(batched).to.deep.equal([])
      })

      it('refuses a share token with no hook on that network, before signing', async () => {
        const { shareClass, sent, reads } = setup({ hook: '0x0000000000000000000000000000000000000000' })
        const error = await rejection(method.run(shareClass))

        expect(error.message).to.include('has no hook on centrifuge network 2')
        expect(sent).to.deep.equal([])
        expect(reads.map((read) => read.functionName)).to.not.include('manager')
      })
    })
  }

  it('reads manager(token, signer) and wards(signer) on the hook', async () => {
    const { shareClass, reads } = setup()
    await shareClass.freezeMemberAsHookManager(investor, SPOKE)

    expect(reads.find((read) => read.functionName === 'shareToken')?.address.toLowerCase()).to.equal(
      SPOKE_REGISTRY.toLowerCase()
    )
    expect(reads.find((read) => read.functionName === 'hook')?.address).to.equal(SHARE)
    const manager = reads.find((read) => read.functionName === 'manager')
    expect(manager?.address).to.equal(HOOK)
    expect(manager?.args).to.deep.equal([SHARE, signer])
    const wards = reads.find((read) => read.functionName === 'wards')
    expect(wards?.address).to.equal(HOOK)
    expect(wards?.args).to.deep.equal([signer])
  })

  it('lets a ward that is not a hook manager sign', async () => {
    const { shareClass, sent } = setup({ manager: false, ward: true })
    await shareClass.unfreezeMemberAsHookManager(investor, SPOKE)
    expect(sent).to.have.length(1)
  })

  it('counts a hook whose manager read reverts as no hook manager, and still lets a ward sign', async () => {
    const asWard = setup({ manager: 'reverts', ward: true })
    await asWard.shareClass.freezeMemberAsHookManager(investor, SPOKE)
    expect(asWard.sent).to.have.length(1)

    sinon.restore()
    clock = sinon.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] })
    const notWard = setup({ manager: 'reverts', ward: false })
    const error = await rejection(notWard.shareClass.freezeMemberAsHookManager(investor, SPOKE))
    expect(error.message).to.include('neither a hook manager')
    expect(notWard.sent).to.deep.equal([])
  })

  it('surfaces a manager read that fails for another reason instead of judging the signer', async () => {
    const { shareClass, sent } = setup({ manager: 'fails', ward: true })
    const error = await rejection(shareClass.freezeMemberAsHookManager(investor, SPOKE))
    expect(error.message).to.equal('rpc unavailable')
    expect(sent).to.deep.equal([])
  })

  it('refuses a share class with no share token on that network, before signing', async () => {
    const { shareClass, sent } = setup({ share: '0x0000000000000000000000000000000000000000' })
    const error = await rejection(shareClass.freezeMemberAsHookManager(investor, SPOKE))
    expect(error.message).to.include('has no share token on centrifuge network 2')
    expect(sent).to.deep.equal([])
  })

  it('refuses a validUntil before now before reading anything, and accepts now itself', async () => {
    const past = setup()
    const error = await rejection(past.shareClass.updateMemberAsHookManager(investor, NOW - 1, SPOKE))
    expect(error.message).to.include(`validUntil ${NOW - 1} is before now`)
    expect(past.reads).to.deep.equal([])
    expect(past.sent).to.deep.equal([])

    sinon.restore()
    clock = sinon.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] })
    const present = setup()
    await present.shareClass.updateMemberAsHookManager(investor, NOW, SPOKE)
    expect(decode(present.sent[0]!.data).args).to.deep.equal([SHARE, investor, BigInt(NOW)])
  })

  // The kill-switch list is fixed at module load, so this reads the source: the methods consult no cross-chain
  // messaging check, and send no message that `wrapTransaction` would refuse for a disabled network.
  it('does not consult the cross-chain messaging kill-switch, so an emergency freeze works with messaging off', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ShareClass.ts'), 'utf8')
    const start = source.indexOf('  updateMemberAsHookManager(')
    const end = source.indexOf('\n  /**', source.indexOf('  #callHookAsManager('))
    expect(start).to.be.greaterThan(-1)
    expect(end).to.be.greaterThan(start)
    const body = source.slice(start, end)
    expect(body).to.not.match(/CrosschainMessaging|CrosschainEnabled|messages:/)
  })
})

/** A client whose chain reads are faked but whose `_transact` is real, for `buildOnly`. */
function setupForBuild() {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  sinon
    .stub(centrifuge as any, '_poolRows')
    .returns(of([{ id: poolId.toString(), protocolVersion: '3.3', migrationStatus: 'live' }]))
  stubMigrationRows(centrifuge)
  sinon.stub(centrifuge, '_migrationGate').resolves()
  const readContract = async (read: Read) =>
    ({ shareToken: SHARE, hook: HOOK, manager: true, wards: 0n })[read.functionName as 'hook']
  sinon.stub(centrifuge, 'getClient').returns(thenable({ readContract }) as any)
  sinon.stub(centrifuge, 'getChainConfig').returns(thenable(baseSepolia) as any)
  sinon.stub(centrifuge as any, '_idToChain').callsFake(() => thenable(CHAIN_ID))
  const shareClass = new ShareClass(centrifuge, new Pool(centrifuge, poolId), scId.raw)
  return { centrifuge, shareClass }
}
