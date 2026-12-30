import { ABIS_V3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { readFileSync } from 'node:fs'
import { firstValueFrom, lastValueFrom, of, toArray } from 'rxjs'
import sinon from 'sinon'
import { concatHex, encodeAbiParameters, encodeEventTopics, encodePacked, keccak256, pad } from 'viem'
import { Centrifuge } from './Centrifuge.js'
import { stubChain } from './tests/utils.js'
import type { HexString } from './types/index.js'
import { LAYER_ZERO_ENDPOINT_ABI } from './utils/layerZeroDelivery.js'
import { makeThenable } from './utils/rx.js'
import { PoolId, ShareClassId } from './utils/types.js'

const FROM = 1
const TO = 2
const SRC_EID = 40161
const DST_EID = 40245
const TX_HASH = `0x${'ab'.repeat(32)}` as HexString
const LZ_SOURCE = '0xa000000000000000000000000000000000000001' as HexString
const LZ_DESTINATION = '0xb000000000000000000000000000000000000002' as HexString
const SOURCE_ENDPOINT = '0xe000000000000000000000000000000000000001' as HexString
const DESTINATION_ENDPOINT = '0xe000000000000000000000000000000000000002' as HexString
const CHAINLINK = '0xc000000000000000000000000000000000000003' as HexString
const SELECTOR = 7801139999541420232n
const CCIP_ID = '0x840b04d314c542ed1da2530f9ed7f6bd501c6cbc4bf92669f16715c250e5db0d' as HexString
const GUID = '0x7ab829f330b45de2e9c1cbc1c247d497e9285f62d615549ba8ea55a8498dbd68' as HexString
const MESSAGE = '0x0101' as HexString

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./utils/__fixtures__/adapterVerifications/${name}`, import.meta.url), 'utf8'))

function packetSentLog(): any {
  const encoded = encodePacked(
    ['uint8', 'uint64', 'uint32', 'bytes32', 'uint32', 'bytes32', 'bytes32', 'bytes'],
    [1, 1n, SRC_EID, pad(LZ_SOURCE, { size: 32 }), DST_EID, pad(LZ_DESTINATION, { size: 32 }), GUID, MESSAGE]
  )
  return {
    address: SOURCE_ENDPOINT,
    topics: encodeEventTopics({ abi: LAYER_ZERO_ENDPOINT_ABI, eventName: 'PacketSent' }),
    data: encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }, { type: 'address' }], [encoded, '0x', CHAINLINK]),
  }
}

const ccipLog: any = {
  address: '0xc3423f3fb30857d9c14717b119884b1b63d250b7',
  topics: [
    '0x371bc2ff0a006f4ef863b1d27a065d4e9f938b6d883eb154572b4aea593b32cc',
    pad(`0x${SELECTOR.toString(16)}`, { size: 32 }),
    pad(CHAINLINK, { size: 32 }),
    CCIP_ID,
  ],
  data: '0x',
}

/**
 * A Centrifuge whose chains hold one LayerZero packet (stuck on the destination unless `delivered`) and one CCIP
 * message, and whose `fetch` answers the two public APIs from `answers`.
 */
function setup({
  delivered = false,
  chainlinkAdapter = CHAINLINK,
  answers,
  receipt = async () => ({ logs: [packetSentLog(), ccipLog] }),
}: {
  delivered?: boolean
  /** The send receipt, or a failure to read it. */
  receipt?: () => Promise<{ logs: any[] }>
  /** `null` for a chain where the address book lists none. */
  chainlinkAdapter?: HexString | null
  answers: (url: string) => { status: number; body?: unknown }
}) {
  const centrifuge = new Centrifuge({ environment: 'testnet' })
  sinon
    .stub(centrifuge, 'protocolContext')
    .callsFake(
      (target) =>
        makeThenable(
          of(
            (target as any).centrifugeId === FROM
              ? { layerZeroAdapter: LZ_SOURCE, chainlinkAdapter: chainlinkAdapter ?? undefined }
              : { layerZeroAdapter: LZ_DESTINATION }
          )
        ) as any
    )
  stubChain(centrifuge, {
    readContract: async ({ address, functionName, args }: any) => {
      if (functionName === 'endpoint') return address === LZ_SOURCE ? SOURCE_ENDPOINT : DESTINATION_ENDPOINT
      if (functionName === 'eid') return DST_EID
      if (functionName === 'lazyInboundNonce') return delivered ? 1n : 0n
      if (functionName === 'inboundPayloadHash') {
        return delivered ? `0x${'0'.repeat(64)}` : keccak256(concatHex([GUID, MESSAGE]))
      }
      if (functionName === 'destinations') {
        expect(args).to.deep.equal([TO])
        return [SELECTOR, CHAINLINK]
      }
      throw new Error(`unexpected read ${functionName}`)
    },
    getTransactionReceipt: receipt,
  })
  const requests: { url: string; init: RequestInit | undefined }[] = []
  sinon.stub(globalThis, 'fetch').callsFake(async (input: any, init?: RequestInit) => {
    const url = String(input)
    requests.push({ url, init })
    const { status, body } = answers(url)
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  })
  return { centrifuge, requests }
}

function lzScan(status: string) {
  const scan = fixture('layerzero-scan-delivered.json')
  scan.data[0].guid = GUID
  scan.data[0].status = { name: status }
  return scan
}

describe('Centrifuge.adapterVerifications', () => {
  afterEach(() => sinon.restore())

  it('reports one entry per message and adapter with a resolver, from both public APIs, without credentials', async () => {
    const { centrifuge, requests } = setup({
      answers: (url) =>
        url.startsWith('https://scan.layerzero-api.com/')
          ? { status: 200, body: lzScan('PAYLOAD_STORED') }
          : { status: 200, body: fixture('ccip-message-success.json') },
    })

    const entries = await centrifuge.adapterVerifications(FROM, TO, TX_HASH)

    expect(entries.map((e) => [e.adapter, e.messageId, e.stage, e.manualExecution])).to.deep.equal([
      ['layerZero', GUID, 'verified', true],
      ['chainlink', CCIP_ID, 'executed', false],
    ])
    expect(entries[0]!.verifiers).to.have.length(5)
    expect(requests.map((r) => r.url)).to.have.members([
      `https://scan.layerzero-api.com/v1/messages/tx/${TX_HASH}`,
      `https://api.ccip.chain.link/v2/messages/${CCIP_ID}`,
    ])
    for (const { init } of requests) expect(init).not.to.have.property('credentials')
  })

  it('gives no entry for a chain without a Chainlink adapter, since only adapters with a resolver report', async () => {
    const { centrifuge } = setup({
      chainlinkAdapter: null,
      answers: () => ({ status: 200, body: lzScan('DELIVERED') }),
    })
    const entries = await centrifuge.adapterVerifications(FROM, TO, TX_HASH)
    expect(entries.map((e) => e.adapter)).to.deep.equal(['layerZero'])
  })

  it('reports a resolver that fails as one unknown entry with its error, and keeps the others', async () => {
    const { centrifuge } = setup({
      answers: (url) =>
        url.startsWith('https://scan.layerzero-api.com/')
          ? { status: 200, body: lzScan('DELIVERED') }
          : { status: 500 },
    })
    const entries = await centrifuge.adapterVerifications(FROM, TO, TX_HASH)
    expect(entries[1]).to.include({
      adapter: 'chainlink',
      stage: 'unknown',
      source: 'chain',
      error: 'CCIP API answered 500',
    })
  })

  it('keeps the chain answer when LayerZero Scan fails', async () => {
    const { centrifuge } = setup({
      delivered: true,
      answers: (url) =>
        url.startsWith('https://scan.layerzero-api.com/')
          ? { status: 503 }
          : { status: 200, body: fixture('ccip-message-success.json') },
    })
    const [lz] = await centrifuge.adapterVerifications(FROM, TO, TX_HASH)
    expect(lz).to.include({
      adapter: 'layerZero',
      stage: 'executed',
      source: 'chain',
      error: 'LayerZero Scan answered 503',
    })
  })

  it('re-reads every 15 seconds until every entry is final, then completes', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout'] })
    let ccipReads = 0
    const { centrifuge } = setup({
      delivered: true,
      answers: (url) => {
        if (url.startsWith('https://scan.layerzero-api.com/')) return { status: 200, body: lzScan('DELIVERED') }
        ccipReads++
        return {
          status: 200,
          body: { ...fixture('ccip-message-success.json'), status: ccipReads === 1 ? 'VERIFYING' : 'SUCCESS' },
        }
      },
    })

    const all = lastValueFrom(centrifuge.adapterVerifications(FROM, TO, TX_HASH).pipe(toArray()))
    await clock.tickAsync(0)
    await clock.tickAsync(15_000)
    const emitted = await all

    expect(emitted.map((entries) => entries.map((e) => e.stage))).to.deep.equal([
      ['executed', 'verifying'],
      ['executed', 'executed'],
    ])
    expect(ccipReads).to.equal(2)
  })

  it('never puts an RPC URL from a failed chain read into an error, since it can carry a key', async () => {
    const { centrifuge } = setup({
      answers: () => ({ status: 200, body: lzScan('DELIVERED') }),
      receipt: async () => {
        throw new Error('HTTP request failed. URL: https://rpc.example.org/v2/SECRET_KEY Details: timeout')
      },
    })
    const entries = await firstValueFrom(centrifuge.adapterVerifications(FROM, TO, TX_HASH))
    expect(entries.map((e) => [e.adapter, e.stage, e.source, e.error])).to.deep.equal([
      ['layerZero', 'unknown', 'none', 'Could not read the LayerZero deliveries'],
      ['chainlink', 'unknown', 'none', "Could not read the send transaction's receipt"],
    ])
    for (const entry of entries) expect(entry.error).not.to.match(/https?:|SECRET_KEY/)
  })

  it('completes at once with no entry when the transaction has no LayerZero or Chainlink leg', async () => {
    const { centrifuge, requests } = setup({
      chainlinkAdapter: null,
      answers: () => ({ status: 500 }),
      receipt: async () => ({ logs: [] }),
    })
    const emitted = await lastValueFrom(centrifuge.adapterVerifications(FROM, TO, TX_HASH).pipe(toArray()))
    expect(emitted).to.deep.equal([[]])
    expect(requests).to.deep.equal([])
  })

  it('keeps reading a 1.x lane message whose id the CCIP search does not list yet, until it is listed and final', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout'] })
    let searches = 0
    const { centrifuge } = setup({
      delivered: true,
      receipt: async () => ({ logs: [packetSentLog()] }),
      answers: (url) => {
        if (url.startsWith('https://scan.layerzero-api.com/')) return { status: 200, body: lzScan('DELIVERED') }
        if (url.includes('sourceTransactionHash')) {
          searches++
          const data =
            searches === 1
              ? []
              : [{ messageId: CCIP_ID, sender: CHAINLINK, destNetworkInfo: { chainSelector: SELECTOR.toString() } }]
          return { status: 200, body: { data } }
        }
        return { status: 200, body: fixture('ccip-message-success.json') }
      },
    })

    const all = lastValueFrom(centrifuge.adapterVerifications(FROM, TO, TX_HASH).pipe(toArray()))
    await clock.tickAsync(0)
    // The first read failed (an id not listed yet), so the next comes after 30 seconds.
    await clock.tickAsync(30_000)
    const emitted = await all

    expect(emitted.map((entries) => entries.map((e) => [e.adapter, e.stage, e.error]))).to.deep.equal([
      [
        ['layerZero', 'executed', undefined],
        ['chainlink', 'sent', 'Message id not listed yet'],
      ],
      [
        ['layerZero', 'executed', undefined],
        ['chainlink', 'executed', undefined],
      ],
    ])
  })

  it('backs off after failed reads, doubling from 15 seconds up to 5 minutes, and ends after 10 in a row', async () => {
    const clock = sinon.useFakeTimers({
      toFake: ['setInterval', 'setTimeout', 'clearInterval', 'clearTimeout', 'Date'],
    })
    const readAt: number[] = []
    const { centrifuge } = setup({
      delivered: true,
      answers: (url) => {
        if (url.startsWith('https://scan.layerzero-api.com/')) return { status: 200, body: lzScan('DELIVERED') }
        readAt.push(Date.now())
        return { status: 429 }
      },
    })

    const all = lastValueFrom(centrifuge.adapterVerifications(FROM, TO, TX_HASH).pipe(toArray()))
    await clock.tickAsync(0)
    await clock.tickAsync(60 * 60_000)
    const emitted = await all

    expect(emitted).to.have.length(10)
    expect(emitted.at(-1)![1]).to.include({ stage: 'unknown', error: 'CCIP API answered 429' })
    const waits = readAt.slice(1).map((at, i) => at - readAt[i]!)
    expect(waits).to.deep.equal([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000, 300_000, 300_000])
  })
})

describe('Centrifuge.managerCallTargetKind', () => {
  afterEach(() => sinon.restore())

  const HUB = '0xd000000000000000000000000000000000000001' as HexString
  const NAV_MANAGER = '0xd000000000000000000000000000000000000002' as HexString
  const HOOK = '0xd000000000000000000000000000000000000003' as HexString
  const RAMP = '0xd000000000000000000000000000000000000004' as HexString
  const SUPERVISOR = '0xd000000000000000000000000000000000000005' as HexString
  const OTHER = '0xd000000000000000000000000000000000000006' as HexString
  const ONCHAIN_PM_FACTORY = '0xd000000000000000000000000000000000000007' as HexString
  const ONCHAIN_PM = '0xd000000000000000000000000000000000000008' as HexString
  const poolId = PoolId.from(FROM, 1)
  const scId = ShareClassId.from(poolId, 1)

  function setupTargets() {
    const centrifuge = new Centrifuge({ environment: 'testnet' })
    sinon.stub(centrifuge, 'protocolContext').returns(
      makeThenable(
        of({
          hub: HUB,
          navManager: NAV_MANAGER,
          fullRestrictionsHook: HOOK,
          onchainPMFactory: ONCHAIN_PM_FACTORY,
          contractAbis: ABIS_V3_3,
        })
      ) as any
    )
    sinon
      .stub(centrifuge, 'pool')
      .returns(makeThenable(of({ shareClasses: () => makeThenable(of([{ id: scId }])) })) as any)
    sinon.stub(centrifuge, '_queryData').callsFake(((name: string) => {
      expect(name).to.equal('onOffRampManagers')
      return makeThenable(of([{ address: RAMP }]))
    }) as any)
    stubChain(centrifuge, {
      readContract: async ({ address, functionName, args }: any) => {
        if (address === ONCHAIN_PM_FACTORY && functionName === 'getAddress') {
          return args[0] === poolId.raw ? ONCHAIN_PM : OTHER
        }
        if (address !== SUPERVISOR) throw new Error('execution reverted')
        if (functionName === 'hub') return HUB
        if (functionName === 'poolId') return poolId.raw
        if (functionName === 'sentinelCount') return 1n
        throw new Error(`unexpected read ${functionName}`)
      },
    })
    return centrifuge
  }

  it('matches a singleton by address, from a right-padded bytes32 target too', async () => {
    const centrifuge = setupTargets()
    expect(await centrifuge.managerCallTargetKind(poolId, TO, NAV_MANAGER)).to.equal('navManager')
    expect(await centrifuge.managerCallTargetKind(poolId, TO, `${HOOK}${'0'.repeat(24)}` as HexString)).to.equal(
      'transferHook'
    )
  })

  it('matches the pool on/off ramps the indexer lists', async () => {
    const centrifuge = setupTargets()
    expect(await centrifuge.managerCallTargetKind(poolId, TO, RAMP)).to.equal('onOffRamp')
  })

  it('recognises the pool Supervisor on the hub chain by its getters, and nowhere else', async () => {
    const centrifuge = setupTargets()
    expect(await centrifuge.managerCallTargetKind(poolId, FROM, SUPERVISOR)).to.equal('supervisor')
    expect(await centrifuge.managerCallTargetKind(poolId, TO, SUPERVISOR)).to.equal(null)
  })

  it('matches the pool OnchainPM at the address its factory gives for the pool', async () => {
    const centrifuge = setupTargets()
    expect(await centrifuge.managerCallTargetKind(poolId, TO, ONCHAIN_PM)).to.equal('onchainPM')
    expect(await centrifuge.managerCallTargetKind(PoolId.from(FROM, 2), TO, ONCHAIN_PM)).to.equal(null)
  })

  it('is null for a target it cannot place', async () => {
    const centrifuge = setupTargets()
    expect(await centrifuge.managerCallTargetKind(poolId, FROM, OTHER)).to.equal(null)
  })
})
