import { expect } from 'chai'
import sinon from 'sinon'
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, keccak256, zeroAddress, type Hex } from 'viem'
import { ABIS_V3_3, BuilderArgumentMismatchError, UnsupportedForProtocolVersionError } from '@centrifuge/protocol'
import type { Centrifuge } from '../Centrifuge.js'
import { BridgeHookMismatchError } from '../errors.js'
import { ctx, entitiesOf, HUB, pool32Id, pool33Id, scId33, setupV33, signer, SPOKE, who } from '../tests/hubGroup.js'
import type { HexString } from '../types/index.js'
import { Balance } from '../utils/BigInt.js'
import { bridgeAuthorizationKey, type BridgeTransfer } from '../utils/bridgeLimit.js'
import { addressToBytes32 } from '../utils/index.js'
import { ShareClassId } from '../utils/types.js'
import type { ShareClass } from './ShareClass.js'

// The hub's BridgeCircuitBreaker takes its configuration from `Hub.managerCall` on the hub chain: the dispatcher hands
// a local call to the Envoy, which calls `fromHub`. Built against the bundled testnet registry with a faked chain.

const DECIMALS = 18
const BREAKER = ctx(pool33Id, '3.3').addresses.bridgeCircuitBreaker!.toLowerCase()
const HUB_ADDRESS = ctx(pool33Id, '3.3').addresses.hub!.toLowerCase()
const receiver = '0xA4A7Bb3831958463b3FE3E27A6a160F764341953' as HexString
const OTHER_HOOK = '0x7777777777777777777777777777777777777777' as HexString
const transfer: BridgeTransfer = {
  originCentrifugeId: SPOKE,
  targetCentrifugeId: HUB,
  sender: who,
  receiver,
  amount: new Balance(5_000_000n, DECIMALS),
}
const TRANSFER_LAYOUT = [
  { type: 'uint8' },
  { type: 'bytes16' },
  { type: 'uint16' },
  { type: 'uint16' },
  { type: 'bytes32' },
  { type: 'bytes32' },
  { type: 'uint128' },
] as const

/** A v3.3 pool whose bridging hook is `hook` (the book's breaker by default), and its authorization counts. */
function setup({ hook = BREAKER as HexString, counts = new Map<HexString, bigint>() } = {}) {
  const keys: HexString[] = []
  const { centrifuge, build, readContract } = setupV33({
    decimals: DECIMALS,
    bridgingHook: hook,
    authorizations: ([key]: [HexString]) => {
      keys.push(key)
      return counts.get(key) ?? 0n
    },
  })
  const { shareClass } = entitiesOf(centrifuge)
  return { centrifuge, build, readContract, shareClass, keys }
}

/** The one `Hub.managerCall` a write builds, with its payload. */
async function built(build: (tx: any) => Promise<any>, tx: unknown) {
  const result = await build(tx)
  const call = decodeFunctionData({ abi: ABIS_V3_3.Hub, data: result.data as Hex })
  expect(call.functionName).to.equal('managerCall')
  const [poolId, centrifugeId, target, payload, extraGasLimit, localValue, refund] = call.args as readonly any[]
  return { result, poolId, centrifugeId, target, payload: payload as Hex, extraGasLimit, localValue, refund }
}

async function rejection(promise: PromiseLike<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a refusal')
}

const writes = [
  {
    method: 'setBridgeLimit',
    run: (shareClass: ShareClass) => shareClass.setBridgeLimit(SPOKE, new Balance(1_000n, DECIMALS), 3_600),
    layout: [{ type: 'uint8' }, { type: 'bytes16' }, { type: 'uint16' }, { type: 'uint128' }, { type: 'uint32' }],
    decoded: [1, scId33.raw, SPOKE, 1_000n, 3_600],
  },
  {
    method: 'setBridgePaused',
    run: (shareClass: ShareClass) => shareClass.setBridgePaused(true),
    layout: [{ type: 'uint8' }, { type: 'bytes16' }, { type: 'bool' }],
    decoded: [0, scId33.raw, true],
  },
  {
    method: 'authorizeBridgeTransfer',
    run: (shareClass: ShareClass) => shareClass.authorizeBridgeTransfer(transfer),
    layout: TRANSFER_LAYOUT,
    decoded: [2, scId33.raw, SPOKE, HUB, addressToBytes32(who), addressToBytes32(receiver), 5_000_000n],
  },
  {
    method: 'cancelBridgeTransferAuthorizations',
    run: (shareClass: ShareClass) => shareClass.cancelBridgeTransferAuthorizations(transfer),
    layout: TRANSFER_LAYOUT,
    decoded: [3, scId33.raw, SPOKE, HUB, addressToBytes32(who), addressToBytes32(receiver), 5_000_000n],
  },
] as const

describe('ShareClass bridge circuit breaker writes', () => {
  afterEach(() => sinon.restore())

  for (const write of writes) {
    describe(write.method, () => {
      it('builds one local Hub.managerCall on the hub chain to the breaker, with no value and no message', async () => {
        const { build, shareClass } = setup()
        const call = await built(build, write.run(shareClass))

        expect(call.result.centrifugeId).to.equal(HUB)
        expect(call.result.to.toLowerCase()).to.equal(HUB_ADDRESS)
        expect(call.result.value, 'the breaker reverts on any value').to.equal(0n)
        expect(call.result.messages).to.equal(undefined)
        expect(call.poolId).to.equal(pool33Id.raw)
        expect(call.centrifugeId, 'the breaker lives on the hub chain').to.equal(HUB)
        expect(call.target).to.equal(addressToBytes32(BREAKER as HexString))
        expect(call.extraGasLimit).to.equal(0n)
        expect(call.localValue).to.equal(0n)
        expect(call.refund.toLowerCase()).to.equal(signer)
        expect(decodeAbiParameters(write.layout, call.payload)).to.deep.equal(write.decoded)
      })

      it('names the pool for the hub policy check', async () => {
        const { centrifuge } = setupV33({ decimals: DECIMALS, bridgingHook: BREAKER })
        const yielded = captureBatch(centrifuge)
        const { shareClass } = entitiesOf(centrifuge)
        await write.run(shareClass)

        expect(yielded).to.have.length(1)
        expect(yielded[0]!.contract.toLowerCase()).to.equal(HUB_ADDRESS)
        expect(yielded[0]!.policy).to.deep.equal({ poolId: pool33Id })
        expect(yielded[0]!.messages).to.equal(undefined)
      })

      it('is refused on a v3.2 pool before anything is signed', async () => {
        const { centrifuge, build } = setupV33({ decimals: DECIMALS })
        const { shareClass } = entitiesOf(centrifuge, pool32Id, ShareClassId.from(pool32Id, 1))
        const error = await rejection(build(write.run(shareClass)))

        expect(error).to.be.instanceOf(UnsupportedForProtocolVersionError)
        expect(error.message).to.include(`ShareClass.${write.method}`).and.include('3.3 only')
      })

      it('is refused before signing when the pool bridges through another hook than the breaker', async () => {
        const { build, shareClass } = setup({ hook: OTHER_HOOK })
        const error = await rejection(build(write.run(shareClass)))

        expect(error).to.be.instanceOf(BridgeHookMismatchError)
        expect(error).to.include({ poolId: pool33Id.toString(), hook: OTHER_HOOK, bridgeCircuitBreaker: BREAKER })
        expect(error.message).to.include(`ShareClass.${write.method}`)
      })

      it('is sent to the breaker while the pool has no bridging hook yet', async () => {
        const { build, shareClass } = setup({ hook: zeroAddress })
        const call = await built(build, write.run(shareClass))
        expect(call.target).to.equal(addressToBytes32(BREAKER as HexString))
      })
    })
  }

  it('authorizes the transfer under the key bridgeLimit checks for it', async () => {
    const { build, shareClass } = setup()
    const { payload } = await built(build, shareClass.authorizeBridgeTransfer(transfer))
    const [, scId, origin, target, sender, to, amount] = decodeAbiParameters(TRANSFER_LAYOUT, payload)
    // `BridgeCircuitBreaker._authKey`: the pool id from `fromHub` with the payload's fields.
    const contractKey = keccak256(
      encodeAbiParameters(
        [
          { type: 'uint64' },
          { type: 'bytes16' },
          { type: 'uint16' },
          { type: 'uint16' },
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'uint128' },
        ],
        [pool33Id.raw, scId, origin, target, sender, to, amount]
      )
    )

    // The read `crosschainTransferShares` makes before signing the same transfer.
    const keys: HexString[] = []
    const { centrifuge } = setupV33({
      authorizations: ([key]: [HexString]) => {
        keys.push(key)
        return 1n
      },
    })
    const checking = entitiesOf(centrifuge).shareClass
    sinon.stub(checking, '_readBridgeLimit').resolves({
      kind: 'circuitBreaker',
      originCentrifugeId: SPOKE,
      hook: BREAKER as HexString,
      paused: false,
      rateMax: 0n,
      rateWindow: 0,
      used: 0n,
      windowStart: null,
      remaining: 0n,
      readAt: new Date(0),
    })
    await checking._assertBridgeLimit(SPOKE, HUB, who, receiver, transfer.amount.toBigInt())

    expect(keys).to.deep.equal([contractKey])
    expect(contractKey).to.equal(
      bridgeAuthorizationKey({
        poolId: pool33Id.raw,
        scId: scId33.raw,
        originCentrifugeId: SPOKE,
        targetCentrifugeId: HUB,
        sender: addressToBytes32(who),
        receiver: addressToBytes32(receiver),
        amount: 5_000_000n,
      })
    )
  })

  it('encodes a checksummed sender and receiver as the lower-case left-aligned bytes32 the Spoke sends', async () => {
    const { build, shareClass } = setup()
    const checksummed = '0x19f46D8130e610C6C0f0116EA40Fb781dEFaDE93' as HexString
    const { payload } = await built(build, shareClass.authorizeBridgeTransfer({ ...transfer, sender: checksummed }))
    const [, , , , sender, to] = decodeAbiParameters(TRANSFER_LAYOUT, payload)
    expect(sender).to.equal(`${who}${'0'.repeat(24)}`)
    expect(to).to.equal(`${receiver.toLowerCase()}${'0'.repeat(24)}`)
  })

  describe('refuses before signing', () => {
    const cases: [string, (shareClass: ShareClass) => PromiseLike<unknown>, string][] = [
      ['a zero amount', (s) => s.authorizeBridgeTransfer({ ...transfer, amount: new Balance(0n, DECIMALS) }), 'amount'],
      [
        'the origin as target',
        (s) => s.cancelBridgeTransferAuthorizations({ ...transfer, targetCentrifugeId: SPOKE }),
        'targetCentrifugeId',
      ],
      ['an invalid sender', (s) => s.authorizeBridgeTransfer({ ...transfer, sender: '0x1234' }), 'sender'],
      ['a fractional window', (s) => s.setBridgeLimit(SPOKE, new Balance(1n, DECIMALS), 1.5), 'windowSeconds'],
      ['a window past uint32', (s) => s.setBridgeLimit(SPOKE, new Balance(1n, DECIMALS), 2 ** 32), 'windowSeconds'],
    ]
    for (const [what, run, field] of cases) {
      it(what, async () => {
        const { build, shareClass } = setup()
        const error = await rejection(build(run(shareClass)))
        expect(error).to.be.instanceOf(BuilderArgumentMismatchError)
        expect(error.message).to.include(field)
      })
    }

    it('a share amount in other decimals than the pool', async () => {
      const { build, shareClass } = setup()
      const error = await rejection(
        build(shareClass.authorizeBridgeTransfer({ ...transfer, amount: new Balance(5n, 6) }))
      )
      expect(error.message).to.include(`the pool's ${DECIMALS} decimals`)
    })
  })

  it('sends a window of 0, which CircuitBreakerGuard reads as a cap on what one block carries', async () => {
    for (const max of [0n, 1_000n]) {
      const { build, shareClass } = setup()
      const { payload } = await built(build, shareClass.setBridgeLimit(SPOKE, new Balance(max, DECIMALS), 0))
      expect(decodeAbiParameters(writes[0].layout, payload)).to.deep.equal([1, scId33.raw, SPOKE, max, 0])
      sinon.restore()
    }
  })

  describe('bridgeTransferAuthorizations', () => {
    it('reads the count under the key of the payload authorizeBridgeTransfer sends', async () => {
      const { build, shareClass } = setup()
      const { payload } = await built(build, shareClass.authorizeBridgeTransfer(transfer))
      const [, scId, origin, target, sender, to, amount] = decodeAbiParameters(TRANSFER_LAYOUT, payload)
      const written = keccak256(
        encodeAbiParameters(
          [
            { type: 'uint64' },
            { type: 'bytes16' },
            { type: 'uint16' },
            { type: 'uint16' },
            { type: 'bytes32' },
            { type: 'bytes32' },
            { type: 'uint128' },
          ],
          [pool33Id.raw, scId, origin, target, sender, to, amount]
        )
      )
      sinon.restore()

      const reading = setup({ counts: new Map([[written, 2n]]) })
      const checksummed = { ...transfer, sender: '0x19f46D8130e610C6C0f0116EA40Fb781dEFaDE93' as HexString }
      expect(await reading.shareClass.bridgeTransferAuthorizations(checksummed)).to.equal(2)
      expect(reading.keys).to.deep.equal([written])
      const read = reading.readContract.getCalls().find((call) => call.args[0].functionName === 'authorizations')!
      expect(read.args[0].address.toLowerCase()).to.equal(BREAKER)
    })

    it('reads 0 for a transfer no one authorized, also while the pool has no bridging hook', async () => {
      const { shareClass } = setup({ hook: zeroAddress })
      expect(await shareClass.bridgeTransferAuthorizations(transfer)).to.equal(0)
    })

    it('is refused on a v3.2 pool', async () => {
      const { centrifuge } = setupV33({ decimals: DECIMALS })
      const { shareClass } = entitiesOf(centrifuge, pool32Id, ShareClassId.from(pool32Id, 1))
      const error = await rejection(shareClass.bridgeTransferAuthorizations(transfer))
      expect(error).to.be.instanceOf(UnsupportedForProtocolVersionError)
    })

    it('is refused when the pool bridges through another hook than the breaker', async () => {
      const { shareClass, keys } = setup({ hook: OTHER_HOOK })
      const error = await rejection(shareClass.bridgeTransferAuthorizations(transfer))
      expect(error).to.be.instanceOf(BridgeHookMismatchError)
      expect(keys).to.deep.equal([])
    })

    it('refuses a transfer no write could authorize', async () => {
      const zero = setup()
      const error = await rejection(
        zero.shareClass.bridgeTransferAuthorizations({ ...transfer, amount: new Balance(0n, DECIMALS) })
      )
      expect(error).to.be.instanceOf(BuilderArgumentMismatchError)
      sinon.restore()
      const decimals = setup()
      const wrong = await rejection(
        decimals.shareClass.bridgeTransferAuthorizations({ ...transfer, amount: new Balance(5n, 6) })
      )
      expect(wrong.message).to.include(`the pool's ${DECIMALS} decimals`)
    })
  })
})

type Yielded = { contract: HexString; data: HexString[]; messages?: unknown; policy?: unknown }

/** Runs every transaction as a batch member and keeps what `wrapTransaction` yields. */
function captureBatch(centrifuge: Centrifuge): Yielded[] {
  const yielded: Yielded[] = []
  sinon.stub(centrifuge, '_transact').callsFake(((callback: any, centrifugeId: number) =>
    (async () => {
      const generator = callback({ isBatching: true, signingAddress: signer, centrifugeId, root: centrifuge })
      for (let step = await generator.next(); !step.done; step = await generator.next()) {
        if (step.value && 'contract' in step.value) yielded.push(step.value)
      }
    })()) as any)
  return yielded
}
