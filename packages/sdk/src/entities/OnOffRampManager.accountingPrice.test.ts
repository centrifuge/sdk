import { expect } from 'chai'
import { isObservable, lastValueFrom, Observable, of, toArray } from 'rxjs'
import sinon from 'sinon'
import {
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionData,
  zeroAddress,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ABIS_V3_2 as ABI, ABIS_V3_3, encodeOnOffRampPayload, resolveProtocolContext } from '@centrifuge/protocol'
import { Centrifuge } from '../Centrifuge.js'
import { AssetRegistrationClosedError } from '../errors.js'
import { stubChain, stubProjectedPools } from '../tests/utils.js'
import { MessageType } from '../types/transaction.js'
import { toAccountingTokenId } from '../utils/accountingToken.js'
import { addressToBytes32, encode } from '../utils/index.js'
import { encodeHubManagerCall } from '../utils/protocolVersion.js'
import { makeThenable } from '../utils/rx.js'
import { AssetId, PoolId, ShareClassId } from '../utils/types.js'
import { OnOffRampManager } from './OnOffRampManager.js'
import { Pool } from './Pool.js'
import { PoolNetwork } from './PoolNetwork.js'
import { ShareClass } from './ShareClass.js'

const hubCentrifugeId = 1
const rampCentrifugeId = 13
const hub = '0xcccccccccccccccccccccccccccccccccccccccc'
const hubRegistry = '0x6666666666666666666666666666666666666666'
const spoke = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const spokeRegistry = '0xffffffffffffffffffffffffffffffffffffffff'
const accountingToken = '0xdddddddddddddddddddddddddddddddddddddddd'
const otherAccountingToken = '0x3333333333333333333333333333333333333333'
const factory = '0x2222222222222222222222222222222222222222'
const usdc = '0x4444444444444444444444444444444444444444'
const receiver = '0x5555555555555555555555555555555555555555'
const relayer = '0x7777777777777777777777777777777777777777'
const signingAddress = '0x1111111111111111111111111111111111111111'
const ramp = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const
const usdcAssetId = AssetId.from(rampCentrifugeId, 1)
const withdrawAccountingAssetId = AssetId.from(rampCentrifugeId, 6)
const depositAccountingAssetId = AssetId.from(rampCentrifugeId, 7)

type Batch = { contract: string; data: `0x${string}`[]; messages: Record<number, { type: number }[]> }
type ReadArgs = { address: string; functionName: string; args?: any[] }

function revert(functionName: string, errorName?: 'UnknownAsset') {
  return new ContractFunctionRevertedError({
    abi: ABI.Spoke,
    functionName,
    data: errorName ? encodeErrorResult({ abi: ABI.Spoke, errorName }) : undefined,
    message: 'execution reverted',
  })
}

function registerAssetLog(assetId: AssetId, tokenId: bigint, address: `0x${string}` = spoke) {
  return {
    address,
    topics: encodeEventTopics({
      abi: ABI.Spoke,
      eventName: 'RegisterAsset',
      args: { assetId: assetId.raw, asset: accountingToken, tokenId },
    }),
    data: encodeAbiParameters(
      [{ type: 'uint16' }, { type: 'string' }, { type: 'string' }, { type: 'uint8' }, { type: 'bool' }],
      [rampCentrifugeId, 'Accounting Token', 'ACC', 6, true]
    ),
  }
}

function createSubject({
  hubChain = hubCentrifugeId,
  hubVersion = '3.2' as '3.2' | '3.3',
  spokeVersion = 'v3.2' as 'v3.2' | 'v3.3',
  mode = 'build' as 'build' | 'sign' | 'plan',
  spokeContext = { spoke, onOffRampFactory: factory, accountingToken } as Record<string, unknown>,
  rampAccountingToken = accountingToken as string | Error,
  registered,
  usdcRegistered = true,
  usdcTokenId = 0n,
  isManager = true,
  hubRegistered = true,
  assetToIdError,
  registeredIds = [withdrawAccountingAssetId],
  emitRegisterEvent = true,
  spokeReportsRegistration = true,
}: {
  hubChain?: number
  hubVersion?: '3.2' | '3.3'
  spokeVersion?: 'v3.2' | 'v3.3'
  // 'build' yields the raw hub batch, as buildOnly and batches do; 'sign' sends it; 'plan' lists what it would send.
  mode?: 'build' | 'sign' | 'plan'
  spokeContext?: Record<string, unknown>
  rampAccountingToken?: string | Error
  registered?: Map<bigint, AssetId>
  usdcRegistered?: boolean
  usdcTokenId?: bigint
  isManager?: boolean
  hubRegistered?: boolean
  assetToIdError?: Error
  // The id each successive registration is assigned.
  registeredIds?: AssetId[]
  emitRegisterEvent?: boolean
  spokeReportsRegistration?: boolean
} = {}) {
  const poolId = PoolId.from(hubChain, 15)
  const scId = ShareClassId.from(poolId, 1)
  const withdrawTokenId = toAccountingTokenId(poolId.raw, usdc, false)
  const depositTokenId = toAccountingTokenId(poolId.raw, usdc, true)
  const known =
    registered ??
    new Map([
      [withdrawTokenId, withdrawAccountingAssetId],
      [depositTokenId, depositAccountingAssetId],
    ])

  // A v3.3 hub encodes through the protocol's builders, which need the pool's resolved context. The calldata does not
  // depend on the chain's addresses, so a chain testnet deploys v3.3 on stands in for the ramp chain.
  const hubContext =
    hubVersion === '3.3'
      ? {
          hub,
          hubRegistry,
          protocolVersion: '3.3',
          contractAbis: ABIS_V3_3,
          context: resolveProtocolContext(poolId.raw.toString(), '3.3', {
            environment: 'testnet',
            centrifugeId: hubCentrifugeId,
          }),
        }
      : { hub, hubRegistry, protocolVersion: '3.2', contractAbis: ABI }

  const client = {
    readContract: sinon.stub().callsFake(async ({ address, functionName, args }: ReadArgs) => {
      if (functionName === 'accountingToken') {
        expect(address).to.equal(ramp)
        if (rampAccountingToken instanceof Error) throw rampAccountingToken
        return rampAccountingToken
      }
      if (functionName === 'isRegistered') {
        expect(address).to.equal(hubRegistry)
        expect([...known.values()].map((id) => id.raw)).to.include(args![0])
        return hubRegistered
      }
      expect(address).to.equal(spokeVersion === 'v3.3' ? spokeRegistry : spoke)
      if (functionName === 'idToAsset') {
        expect(args).to.deep.equal([usdcAssetId.raw])
        if (usdcRegistered) return [usdc, usdcTokenId]
        if (spokeVersion === 'v3.3') return [zeroAddress, 0n]
        throw revert('idToAsset', 'UnknownAsset')
      }
      if (functionName === 'assetToId') {
        if (assetToIdError) throw assetToIdError
        expect(args![0]).to.equal(accountingToken)
        const id = known.get(args![1])
        if (id) return id.raw
        if (spokeVersion === 'v3.3') return 0n
        throw revert('assetToId', 'UnknownAsset')
      }
      throw new Error(`unexpected eth_call ${functionName}`)
    }),
  }

  let registrations = 0
  const registerAsset = sinon.spy(async function* (
    _ctx: unknown,
    _origin: number,
    _registerOn: number,
    _asset: string,
    tokenId: bigint
  ) {
    const assetId = registeredIds[registrations++]!
    if (spokeReportsRegistration) known.set(tokenId, assetId)
    yield { type: 'TransactionPending', title: 'Register asset' }
    const confirmed = {
      type: 'TransactionConfirmed',
      title: 'Register asset',
      receipt: { transactionHash: '0xabc', logs: emitRegisterEvent ? [registerAssetLog(assetId, tokenId)] : [] },
    }
    yield confirmed
    return confirmed
  })

  const sent: { centrifugeId: number; data: `0x${string}` }[] = []
  const plan: { title: string; centrifugeId: number }[] = []
  const transacts: { centrifugeId: number; switchChain: boolean }[] = []
  const isPoolManager = sinon.stub().resolves(isManager)

  const root: any = {
    _query: (_keys: unknown, callback: () => unknown) => callback(),
    protocolContext: sinon.stub().callsFake(async (target: unknown) => {
      if (target instanceof PoolId) return hubContext
      if (typeof target === 'number') return { hub, protocolVersion: '3.2', contractAbis: ABI }
      return spokeVersion === 'v3.3'
        ? { contractAbis: ABI, ...spokeContext, protocolVersion: '3.3', spokeRegistry }
        : { protocolVersion: '3.2', contractAbis: ABI, ...spokeContext }
    }),
    getClient: sinon.stub().resolves(client),
    _estimate: sinon.stub().resolves(0n),
    _classifyHubCalls: sinon.stub().resolves([]),
    _idToChain: sinon.stub().callsFake(async (centrifugeId: number) => centrifugeId),
    _reader: { isPoolManager },
    _registerAsset: registerAsset,
    // Mirrors Centrifuge._transact: the callback returns an async generator or an observable.
    _transact: (
      callback: (ctx: any) => AsyncGenerator<unknown> | Observable<unknown>,
      centrifugeId: number,
      options?: { switchChain?: boolean }
    ) => {
      const tx = new Observable<unknown>((subscriber) => {
        transacts.push({ centrifugeId, switchChain: options?.switchChain ?? true })
        const walletClient = {
          getChainId: async () => centrifugeId,
          sendTransaction: async ({ data }: { data: `0x${string}` }) => {
            sent.push({ centrifugeId, data })
            return '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
          },
        }
        const publicClient = {
          getCode: async () => '0x',
          waitForTransactionReceipt: async () => ({ status: 'success', logs: [] }),
        }
        const ctx =
          mode === 'build'
            ? { isBatching: true, isBuilding: true, signingAddress, centrifugeId, root }
            : mode === 'plan'
              ? { isBatching: false, plan, signingAddress, centrifugeId, root }
              : { isBatching: false, signingAddress, centrifugeId, root, walletClient, publicClient }
        const result = callback(ctx)
        if (isObservable(result)) return result.subscribe(subscriber)
        ;(async () => {
          try {
            for await (const item of result) subscriber.next(item)
            subscriber.complete()
          } catch (error) {
            subscriber.error(error)
          }
        })()
        return undefined
      })
      return Object.assign(tx, { centrifugeId })
    },
  }

  const pool = new Pool(root, poolId.raw)
  const network = new PoolNetwork(root, pool, rampCentrifugeId)
  const shareClass = new ShareClass(root, pool, scId)
  const manager = new OnOffRampManager(root, network, shareClass, ramp)

  const updateContractCall = (payload: `0x${string}`) =>
    encodeFunctionData({
      abi: ABI.Hub,
      functionName: 'updateContract',
      args: [poolId.raw, scId.raw, rampCentrifugeId, addressToBytes32(ramp), payload, 0n, signingAddress],
    })
  // The hub call that enables `receiver` for the withdraw accounting token, in the hub's encoding.
  const offrampCall = () =>
    hubVersion === '3.3'
      ? encodeHubManagerCall(hubContext as any, {
          centrifugeId: rampCentrifugeId,
          target: ramp,
          payload: encodeOnOffRampPayload({
            kind: 'offramp',
            assetId: usdcAssetId.toString(),
            receiver,
            enabled: true,
          }),
          label: 'OnOffRamp.offramp',
          refund: signingAddress,
        })
      : updateContractCall(offrampPayload)
  const notifyAssetPriceCall = (assetId: AssetId) =>
    encodeFunctionData({
      abi: hubContext.contractAbis.Hub,
      functionName: 'notifyAssetPrice',
      args: [poolId.raw, scId.raw, assetId.raw, signingAddress],
    })
  const pricedMessages = {
    [rampCentrifugeId]: [
      { type: MessageType.TrustedContractUpdate, poolId },
      { type: MessageType.NotifyPricePoolPerAsset, poolId },
    ],
  }

  return {
    manager,
    client,
    registerAsset,
    isPoolManager,
    transacts,
    plan,
    getClient: root.getClient as sinon.SinonStub,
    classify: root._classifyHubCalls as sinon.SinonStub,
    sent,
    poolId,
    withdrawTokenId,
    depositTokenId,
    updateContractCall,
    offrampCall,
    notifyAssetPriceCall,
    pricedMessages,
  }
}

async function emitted(tx: unknown) {
  return lastValueFrom((tx as Observable<unknown>).pipe(toArray()))
}

async function rejection(tx: unknown) {
  try {
    await emitted(tx)
  } catch (error) {
    return error as Error
  }
  throw new Error('expected the transaction to fail')
}

function reads(client: ReturnType<typeof createSubject>['client']) {
  return client.readContract.getCalls().map((call) => call.args[0].functionName as string)
}

function multicallOf(data: `0x${string}`) {
  return decodeFunctionData({ abi: ABI.Multicall, data }).args![0] as `0x${string}`[]
}

const offrampPayload = encode([2, usdcAssetId.raw, receiver, true])
// A pool fully on v3.3, the only one whose ramp can register its accounting token.
const v33 = { hubVersion: '3.3', spokeVersion: 'v3.3' } as const
const onrampPayload = encode([0, usdcAssetId.raw, true])

describe('OnOffRampManager accounting-token price notification', () => {
  afterEach(() => {
    sinon.restore()
  })

  describe('building (buildOnly, batches)', () => {
    it('appends the price of the withdraw accounting token when enabling a receiver', async () => {
      const s = createSubject()

      const items = await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(items).to.have.length(1)
      const batch = items[0] as Batch
      expect(batch.contract).to.equal(hub)
      expect(batch.data).to.deep.equal([
        s.updateContractCall(offrampPayload),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
      expect(batch.messages).to.deep.equal(s.pricedMessages)
    })

    it('appends the price of the deposit (liability) accounting token when enabling an onramp asset', async () => {
      const s = createSubject()

      const [batch] = (await emitted(s.manager.setAsset(usdcAssetId))) as Batch[]

      expect(batch!.data).to.deep.equal([
        s.updateContractCall(onrampPayload),
        s.notifyAssetPriceCall(depositAccountingAssetId),
      ])
      const assetToId = s.client.readContract.getCalls().find((call) => call.args[0].functionName === 'assetToId')
      expect(assetToId!.args[0].args).to.deep.equal([accountingToken, s.depositTokenId])
    })

    for (const method of ['setAsset', 'setReceiver'] as const) {
      it(`${method} rejects an unregistered token before building an update without its price`, async () => {
        const s = createSubject({ hubVersion: '3.3', spokeVersion: 'v3.3', registered: new Map() })
        const tx =
          method === 'setAsset' ? s.manager.setAsset(usdcAssetId) : s.manager.setReceiver(usdcAssetId, receiver)

        const error = await rejection(tx)

        expect(error.message).to.contain('Register it with registerAsset, passing the pool')
        expect(error.message).to.contain('before building or batching')
        expect(s.registerAsset.called).to.equal(false)
        expect(s.sent).to.have.length(0)
        expect(s.isPoolManager.called).to.equal(false)
      })
    }

    it('disabling a receiver and setRelayer send only the trusted call and read nothing', async () => {
      const s = createSubject()

      const [disable] = (await emitted(s.manager.setReceiver(usdcAssetId, receiver, false))) as Batch[]
      const [relay] = (await emitted(s.manager.setRelayer(relayer))) as Batch[]

      expect(disable!.data).to.deep.equal([s.updateContractCall(encode([2, usdcAssetId.raw, receiver, false]))])
      expect(relay!.data).to.deep.equal([s.updateContractCall(encode([1, relayer, true]))])
      expect(s.client.readContract.called).to.equal(false)
    })

    it('sends no price for a legacy ramp, even on a network that lists onOffRampFactory', async () => {
      const s = createSubject({ rampAccountingToken: revert('accountingToken') })

      const [batch] = (await emitted(s.manager.setAsset(usdcAssetId))) as Batch[]

      expect(batch!.data).to.deep.equal([s.updateContractCall(onrampPayload)])
      expect(reads(s.client)).to.deep.equal(['accountingToken'])
    })

    it('prices a new ramp on a network whose registry lists only the legacy factory', async () => {
      const s = createSubject({ spokeContext: { spoke, onOfframpManagerFactory: factory, accountingToken } })

      const [batch] = (await emitted(s.manager.setReceiver(usdcAssetId, receiver))) as Batch[]

      expect(batch!.data).to.deep.equal([
        s.updateContractCall(offrampPayload),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
    })

    it('throws when the ramp deposits a token the registry does not list', async () => {
      const s = createSubject({ rampAccountingToken: otherAccountingToken })

      const error = await rejection(s.manager.setReceiver(usdcAssetId, receiver))

      expect(error.message).to.contain(`deposits accounting token ${otherAccountingToken}`)
    })

    it('propagates a failed ramp read instead of treating the ramp as legacy', async () => {
      const s = createSubject({ rampAccountingToken: new Error('fetch failed') })

      expect((await rejection(s.manager.setAsset(usdcAssetId))).message).to.equal('fetch failed')
    })

    it('propagates a spoke read failure other than UnknownAsset', async () => {
      const s = createSubject({ assetToIdError: new Error('fetch failed') })

      expect((await rejection(s.manager.setReceiver(usdcAssetId, receiver))).message).to.equal('fetch failed')
    })

    it('refuses an ERC-6909 ramp asset before paying for the hub transaction', async () => {
      const s = createSubject({ usdcTokenId: 7n })

      const error = await rejection(s.manager.setAsset(usdcAssetId))

      expect(error.message).to.contain('ERC-6909 token 7')
      expect(reads(s.client)).to.not.include('assetToId')
    })

    it('throws when the spoke maps the accounting token but the hub does not know it yet', async () => {
      for (const mode of ['build', 'sign'] as const) {
        const s = createSubject({ mode, hubRegistered: false })

        const error = await rejection(s.manager.setReceiver(usdcAssetId, receiver))

        expect(error.message).to.contain(`hub on centrifugeId ${hubCentrifugeId} does not know it yet`)
        expect(error.message).to.contain(withdrawAccountingAssetId.toString())
        expect(s.registerAsset.called).to.equal(false)
        expect(s.sent).to.have.length(0)
      }
    })

    it('throws when the ramp asset itself is not registered on the spoke', async () => {
      for (const spokeVersion of ['v3.2', 'v3.3'] as const) {
        const s = createSubject({ spokeVersion, usdcRegistered: false })

        const error = await rejection(s.manager.setAsset(usdcAssetId))

        expect(error.message).to.contain(`Asset ${usdcAssetId.toString()} is not registered on spoke ${spoke}`)
      }
    })
  })

  describe('an unregistered token of a pool not on v3.3 on the ramp chain, where only v3.3 still registers', () => {
    for (const [label, hubVersion] of [
      ['whose hub is on v3.2', '3.2'],
      ['whose migration has not onboarded the ramp chain', '3.3'],
    ] as const) {
      for (const mode of ['build', 'sign'] as const) {
        it(`refuses (${mode}) a pool ${label} before reading the hub manager or registering`, async () => {
          const s = createSubject({ hubVersion, spokeVersion: 'v3.2', mode, registered: new Map(), isManager: false })

          const error = await rejection(s.manager.setReceiver(usdcAssetId, receiver))

          expect(error).to.be.instanceOf(AssetRegistrationClosedError)
          expect((error as AssetRegistrationClosedError).reason).to.equal('poolNotOnV3_3')
          expect((error as AssetRegistrationClosedError).centrifugeId).to.equal(rampCentrifugeId)
          expect(error.message).to.contain('Migrate the pool, or finish its migration')
          expect(s.isPoolManager.called).to.equal(false)
          expect(s.registerAsset.called).to.equal(false)
          expect(s.sent).to.have.length(0)
        })
      }
    }

    it('still prices a token already registered on a spoke not yet onboarded', async () => {
      const s = createSubject({ hubVersion: '3.3', spokeVersion: 'v3.2' })

      const error = await emitted(s.manager.setReceiver(usdcAssetId, receiver)).then(
        () => null,
        (e: unknown) => e as Error
      )

      expect(error).to.not.be.instanceOf(AssetRegistrationClosedError)
      expect(s.registerAsset.called).to.equal(false)
    })
  })

  describe('v3.3 spoke (lookups through its SpokeRegistry)', () => {
    it('prices a registered token read from the registry', async () => {
      const s = createSubject({ spokeVersion: 'v3.3' })

      const [batch] = (await emitted(s.manager.setReceiver(usdcAssetId, receiver))) as Batch[]

      expect(batch!.data).to.deep.equal([
        s.updateContractCall(offrampPayload),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
      const lookups = s.client.readContract
        .getCalls()
        .filter((call) => ['idToAsset', 'assetToId'].includes(call.args[0].functionName))
      expect(lookups.map((call) => call.args[0].address)).to.deep.equal([spokeRegistry, spokeRegistry])
    })

    it('treats a zero id as unregistered and registers before pricing', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map() })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.registerAsset.calledOnce).to.equal(true)
      expect(multicallOf(s.sent.at(-1)!.data)).to.deep.equal([
        s.offrampCall(),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
    })
  })

  describe('planning (planTransactions)', () => {
    it('plans the one priced hub transaction when the token is registered, sending nothing', async () => {
      const s = createSubject({ mode: 'plan' })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.plan).to.deep.equal([{ title: 'Enable Receiver', centrifugeId: hubCentrifugeId }])
      expect(s.sent).to.have.length(0)
    })

    it('plans the spoke registration before the hub update when the token is unregistered, registering nothing', async () => {
      const s = createSubject({ ...v33, mode: 'plan', registered: new Map() })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.plan).to.deep.equal([
        { title: 'Register asset', centrifugeId: rampCentrifugeId },
        { title: 'Enable Receiver', centrifugeId: hubCentrifugeId },
      ])
      expect(s.registerAsset.called).to.equal(false)
      expect(s.sent).to.have.length(0)
    })
  })

  describe('signing', () => {
    it('reads the accounting token registration from the hub registry before signing', async () => {
      for (const [update, accountingAssetId] of [
        [(s: ReturnType<typeof createSubject>) => s.manager.setAsset(usdcAssetId), depositAccountingAssetId],
        [
          (s: ReturnType<typeof createSubject>) => s.manager.setReceiver(usdcAssetId, receiver),
          withdrawAccountingAssetId,
        ],
      ] as const) {
        const s = createSubject({ mode: 'sign' })

        await emitted(update(s))

        const read = s.client.readContract.getCalls().find((call) => call.args[0].functionName === 'isRegistered')!
        expect(read.args[0]).to.deep.include({ address: hubRegistry, args: [accountingAssetId.raw] })
        expect(s.getClient.calledWith(hubCentrifugeId)).to.equal(true)
        expect(s.sent).to.have.length(1)
      }
    })

    it('sends one priced hub transaction when the token is registered', async () => {
      const s = createSubject({ mode: 'sign' })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.sent).to.have.length(1)
      expect(s.sent[0]!.centrifugeId).to.equal(hubCentrifugeId)
      expect(multicallOf(s.sent[0]!.data)).to.deep.equal([
        s.updateContractCall(offrampPayload),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
      expect(s.registerAsset.called).to.equal(false)
    })

    it('registers an unregistered token on the pool’s Spoke of the ramp chain first, then prices the id from its receipt', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map() })

      const items = await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.isPoolManager.calledOnceWithExactly(s.poolId.raw.toString(), signingAddress)).to.equal(true)
      expect(s.registerAsset.calledOnce).to.equal(true)
      expect(s.registerAsset.firstCall.args.slice(1)).to.deep.equal([
        rampCentrifugeId,
        hubCentrifugeId,
        accountingToken,
        s.withdrawTokenId,
        s.poolId,
      ])
      expect((s.registerAsset.firstCall.args[0] as { centrifugeId: number }).centrifugeId).to.equal(rampCentrifugeId)
      expect(items.map((item: any) => item.title)).to.deep.equal([
        'Register asset',
        'Register asset',
        'Enable Receiver',
        'Enable Receiver',
        'Enable Receiver',
      ])
      expect(s.sent).to.have.length(1)
      expect(s.sent[0]!.centrifugeId).to.equal(hubCentrifugeId)
      expect(multicallOf(s.sent[0]!.data)).to.deep.equal([
        s.offrampCall(),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
    })

    it('signs the spoke registration before the hub update is judged, and sends none once it is refused', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map() })
      s.classify.resolves([
        {
          data: s.offrampCall(),
          functionName: 'managerCall',
          args: null,
          status: 'needs-authorization',
          reason: null,
          delay: 100n,
          validAfter: null,
          expiresAt: null,
        },
      ])

      const items = await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.registerAsset.calledOnce).to.equal(true)
      expect(items.at(-1)).to.deep.include({ type: 'OutOfPolicy' })
      expect(s.sent).to.deep.equal([])
    })

    it('only switches the wallet inside the nested transactions, right before each signature', async () => {
      const plain = createSubject({ mode: 'sign' })
      await emitted(plain.manager.setReceiver(usdcAssetId, receiver))
      expect(plain.transacts).to.deep.equal([
        { centrifugeId: hubCentrifugeId, switchChain: false },
        { centrifugeId: hubCentrifugeId, switchChain: true },
      ])

      const registering = createSubject({ ...v33, mode: 'sign', registered: new Map() })
      await emitted(registering.manager.setReceiver(usdcAssetId, receiver))
      expect(registering.transacts).to.deep.equal([
        { centrifugeId: hubCentrifugeId, switchChain: false },
        { centrifugeId: rampCentrifugeId, switchChain: true },
        { centrifugeId: hubCentrifugeId, switchChain: true },
      ])

      const built = createSubject({ mode: 'build' })
      await emitted(built.manager.setReceiver(usdcAssetId, receiver))
      expect(built.transacts).to.deep.equal([{ centrifugeId: hubCentrifugeId, switchChain: false }])
    })

    it('falls back to the spoke when the receipt carries no matching RegisterAsset event', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map(), emitRegisterEvent: false })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(multicallOf(s.sent.at(-1)!.data)[1]).to.equal(s.notifyAssetPriceCall(withdrawAccountingAssetId))
    })

    it('refuses the hub transaction when neither the receipt nor the spoke reports the registration', async () => {
      const s = createSubject({
        ...v33,
        mode: 'sign',
        registered: new Map(),
        emitRegisterEvent: false,
        spokeReportsRegistration: false,
      })

      const error = await rejection(s.manager.setReceiver(usdcAssetId, receiver))

      expect(error.message).to.contain('does not report it')
      expect(s.sent).to.have.length(0)
    })

    it('does not consult the hub registry for a token it registers itself', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map(), hubRegistered: false })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(reads(s.client)).to.not.include('isRegistered')
      expect(s.registerAsset.calledOnce).to.equal(true)
      expect(s.sent).to.have.length(1)
    })

    it('refuses before registering when the signer is not a hub manager', async () => {
      const s = createSubject({ ...v33, mode: 'sign', registered: new Map(), isManager: false })

      const error = await rejection(s.manager.setAsset(usdcAssetId))

      expect(error.message).to.contain('is not a hub manager')
      expect(s.registerAsset.called).to.equal(false)
      expect(s.sent).to.have.length(0)
    })

    it('keeps the registered id per subscription when the same transaction runs twice at once', async () => {
      const otherId = AssetId.from(rampCentrifugeId, 8)
      const s = createSubject({
        ...v33,
        mode: 'sign',
        registered: new Map(),
        registeredIds: [withdrawAccountingAssetId, otherId],
        spokeReportsRegistration: false,
      })
      const tx = s.manager.setReceiver(usdcAssetId, receiver)

      await Promise.all([emitted(tx), emitted(tx)])

      expect(s.registerAsset.callCount).to.equal(2)
      expect(s.sent.map((sent) => multicallOf(sent.data)[1])).to.have.members([
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
        s.notifyAssetPriceCall(otherId),
      ])
    })
  })

  describe('a pool whose hub is on the ramp chain', () => {
    it('registers and prices on that one chain', async () => {
      const s = createSubject({ ...v33, hubChain: rampCentrifugeId, mode: 'sign', registered: new Map() })

      await emitted(s.manager.setReceiver(usdcAssetId, receiver))

      expect(s.registerAsset.firstCall.args.slice(1, 3)).to.deep.equal([rampCentrifugeId, rampCentrifugeId])
      expect(s.sent).to.have.length(1)
      expect(s.sent[0]!.centrifugeId).to.equal(rampCentrifugeId)
      expect(multicallOf(s.sent[0]!.data)).to.deep.equal([
        s.offrampCall(),
        s.notifyAssetPriceCall(withdrawAccountingAssetId),
      ])
    })

    it('builds the priced update with its messages addressed to that chain', async () => {
      const s = createSubject({ hubChain: rampCentrifugeId })

      const [batch] = (await emitted(s.manager.setAsset(usdcAssetId))) as Batch[]

      expect(batch!.data).to.deep.equal([
        s.updateContractCall(onrampPayload),
        s.notifyAssetPriceCall(depositAccountingAssetId),
      ])
      expect(batch!.messages).to.deep.equal(s.pricedMessages)
    })
  })

  it('reports a payload that cannot be encoded through the transaction, not when the method is called', async () => {
    const s = createSubject()

    const tx = s.manager.setReceiver(usdcAssetId, 'x'.repeat(40) as `0x${string}`)

    expect((await rejection(tx)).name).to.equal('SizeOverflowError')
  })

  it('keeps the hub chain as the transaction chain', () => {
    const s = createSubject()

    expect(s.manager.setReceiver(usdcAssetId, receiver).centrifugeId).to.equal(hubCentrifugeId)
    expect(s.manager.setAsset(usdcAssetId).centrifugeId).to.equal(hubCentrifugeId)
  })

  it('matches the token ids AccountingToken registered for HYB USDC on X Layer', () => {
    const hybPoolId = 281474976710671n
    const xLayerUsdc = '0xb6ceceab302e2e4948951ee7843fc24e92933061'

    expect(toAccountingTokenId(hybPoolId, xLayerUsdc, false)).to.equal(
      411376139330324476711579443248626800522567278819732540068409441n
    )
    expect(toAccountingTokenId(hybPoolId, xLayerUsdc, true)).to.equal(
      57896044618658509087924822828820665506078240959620804587007611736496633229409n
    )
  })
})

describe('OnOffRampManager through the real Centrifuge buildOnly and batch paths (HYB on X Layer)', () => {
  const hybPoolId = new PoolId(281474976710671n)
  const hybScId = ShareClassId.from(hybPoolId, 1)
  const xLayerUsdc = '0xb6ceceab302e2e4948951ee7843fc24e92933061'
  const xLayerUsdcAssetId = new AssetId(67499859160952759170896452279861249n)
  const withdrawAssetId = new AssetId(67499859160952759170896452279861254n)
  const xLayerRamp = '0x9999999999999999999999999999999999999999'
  const fromAddress = '0x7bf090b97f896fb77e852cc98aa52a8cb7dc02ec'

  afterEach(() => sinon.restore())

  function subject(registered: boolean) {
    const centrifuge = new Centrifuge({ environment: 'mainnet' })
    stubProjectedPools(centrifuge, [hybPoolId], '3.2')
    const client = {
      readContract: sinon.stub().callsFake(async ({ functionName, args }: ReadArgs) => {
        if (functionName === 'accountingToken') return '0x15a5D180A4b8da06268260b7B4f89ee7d239B6c5'
        if (functionName === 'spokeRegistry') throw revert('spokeRegistry')
        if (functionName === 'idToAsset') return [xLayerUsdc, 0n]
        if (functionName === 'assetToId') {
          if (!registered) throw revert('assetToId', 'UnknownAsset')
          expect(args![1]).to.equal(toAccountingTokenId(hybPoolId.raw, xLayerUsdc, false))
          return withdrawAssetId.raw
        }
        if (functionName === 'isRegistered') {
          expect(args).to.deep.equal([withdrawAssetId.raw])
          return true
        }
        throw new Error(`unexpected eth_call ${functionName}`)
      }),
    }
    stubChain(centrifuge, client)
    sinon.stub(centrifuge as any, '_estimate').callsFake(() => makeThenable(of(0n)))
    const pool = new Pool(centrifuge, hybPoolId.raw)
    const network = new PoolNetwork(centrifuge, pool, rampCentrifugeId)
    const manager = new OnOffRampManager(centrifuge, network, new ShareClass(centrifuge, pool, hybScId), xLayerRamp)
    return { centrifuge, manager }
  }

  async function hubAddress(centrifuge: Centrifuge) {
    return (await centrifuge.protocolContext({ poolId: hybPoolId, centrifugeId: hubCentrifugeId })).hub
  }

  function hybUpdateContract(payload: `0x${string}`) {
    return encodeFunctionData({
      abi: ABI.Hub,
      functionName: 'updateContract',
      args: [hybPoolId.raw, hybScId.raw, rampCentrifugeId, addressToBytes32(xLayerRamp), payload, 0n, fromAddress],
    })
  }

  const hybOfframpPayload = encode([2, xLayerUsdcAssetId.raw, receiver, true])

  it('buildOnly returns the priced multicall to the hub', async () => {
    const { centrifuge, manager } = subject(true)

    const built = await centrifuge.buildOnly(manager.setReceiver(xLayerUsdcAssetId, receiver), { fromAddress })

    expect(built.to).to.equal(await hubAddress(centrifuge))
    expect(built.calls.map((call) => call.data)).to.deep.equal([
      hybUpdateContract(hybOfframpPayload),
      encodeFunctionData({
        abi: ABI.Hub,
        functionName: 'notifyAssetPrice',
        args: [hybPoolId.raw, hybScId.raw, withdrawAssetId.raw, fromAddress],
      }),
    ])
    expect(built.messages![rampCentrifugeId]!.map((message) => (message as { type: MessageType }).type)).to.deep.equal([
      MessageType.TrustedContractUpdate,
      MessageType.NotifyPricePoolPerAsset,
    ])
  })

  for (const batch of [false, true]) {
    it(`rejects an unregistered accounting token of the v3.2 pool in ${batch ? 'a batch' : 'buildOnly'}, since v3.2 closed asset registration`, async () => {
      const { centrifuge, manager } = subject(false)
      centrifuge.setSigner(privateKeyToAccount(`0x${'ab'.repeat(32)}`))
      const tx = manager.setReceiver(xLayerUsdcAssetId, receiver)

      const error = await centrifuge
        .buildOnly(batch ? centrifuge.batchTransactions('Configure ramp', [manager.setRelayer(relayer), tx]) : tx, {
          fromAddress,
        })
        .then(
          () => undefined,
          (error: Error) => error
        )

      expect(error).to.be.instanceOf(AssetRegistrationClosedError)
      expect((error as AssetRegistrationClosedError).reason).to.equal('poolNotOnV3_3')
    })
  }

  it('a batch with setRelayer carries the trusted calls and the price in one multicall', async () => {
    const { centrifuge, manager } = subject(true)
    centrifuge.setSigner(privateKeyToAccount(`0x${'ab'.repeat(32)}`))

    const built = await centrifuge.buildOnly(
      centrifuge.batchTransactions('Configure ramp', [
        manager.setRelayer(relayer),
        manager.setReceiver(xLayerUsdcAssetId, receiver),
      ]),
      { fromAddress }
    )

    expect(built.calls.map((call) => decodeFunctionData({ abi: ABI.Hub, data: call.data }).functionName)).to.deep.equal(
      ['updateContract', 'updateContract', 'notifyAssetPrice']
    )
  })
})
