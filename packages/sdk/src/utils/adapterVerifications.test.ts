import { GENERATED_ABIS_V3_2, GENERATED_ABIS_V3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { readFileSync } from 'node:fs'
import { decodeFunctionResult, encodeFunctionData, encodeFunctionResult, getAbiItem, type Abi } from 'viem'
import { formatAbiItem } from 'viem/utils'
import type { HexString } from '../types/index.js'
import {
  ApiStatusError,
  CCIP_MESSAGE_SENT_V2,
  CHAINLINK_ADAPTER_ABI,
  ccipMessageIdsFromReceipt,
  ccipMessageIdsFromSearch,
  ccipVerification,
  isFinalVerification,
  layerZeroScanMessages,
  layerZeroVerification,
  MAX_CCIP_MESSAGES_PER_READ,
  mergeLayerZero,
  nextVerificationReadDelay,
  resolveChainlink,
  type CcipMessage,
} from './adapterVerifications.js'

// Trimmed answers of the two public APIs for one mainnet hub transaction that sent to several spokes.
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/adapterVerifications/${name}`, import.meta.url), 'utf8'))

const SEND_TX = '0x1952716dbcb329c9339b52a5e0462e71c4d6bc759e3f7dc9d62f2e73ea74e709' as HexString
const LZ_TO_BSC = '0x7ab829f330b45de2e9c1cbc1c247d497e9285f62d615549ba8ea55a8498dbd68' as HexString
const LZ_TO_AVALANCHE = '0x7af50ee4afe52f49247497d2b2049294ee83508aa546685b008231d39cd8689e' as HexString

const CHAINLINK_ADAPTER = '0x39CF679Eb0Ac9075CFb5f94930A367Ba1557D955' as HexString
const PHAROS_SELECTOR = 7801139999541420232n
const CCIP_ID = '0x840b04d314c542ed1da2530f9ed7f6bd501c6cbc4bf92669f16715c250e5db0d' as HexString

/** Two `CCIPMessageSent` logs of the same transaction from our adapter, to Pharos and to another lane, as mined. */
const CCIP_LOGS = [
  {
    topics: [
      '0x371bc2ff0a006f4ef863b1d27a065d4e9f938b6d883eb154572b4aea593b32cc',
      '0x00000000000000000000000000000000000000000000000075b59c77f9926079',
      '0x00000000000000000000000039cf679eb0ac9075cfb5f94930a367ba1557d955',
      '0x0609b7d916fbe9b3c505e71ff65ce8ea47054b35cc71f7b3fc722c4e193ff549',
    ],
  },
  {
    topics: [
      '0x371bc2ff0a006f4ef863b1d27a065d4e9f938b6d883eb154572b4aea593b32cc',
      '0x0000000000000000000000000000000000000000000000006c43377f53c1e0c8',
      '0x00000000000000000000000039cf679eb0ac9075cfb5f94930a367ba1557d955',
      CCIP_ID,
    ],
  },
] as any[]

describe('adapterVerifications', () => {
  describe('LayerZero', () => {
    const scan = layerZeroScanMessages(fixture('layerzero-scan-delivered.json'))

    it('takes required and optional DVNs from the destination inbound configuration, required first', () => {
      const entry = layerZeroVerification(scan[0]!, SEND_TX)
      expect(entry.stage).to.equal('executed')
      expect(entry.messageId).to.equal(LZ_TO_BSC)
      expect(entry.optionalThreshold).to.equal(2)
      expect(entry.verifiers.map((v) => [v.name, v.required, v.status])).to.deep.equal([
        ['Deutsche Telekom', true, 'verified'],
        ['Canary', true, 'verified'],
        ['Twinstake', false, 'verified'],
        ['P2P', false, 'verified'],
        ['Nansen', false, 'verified'],
      ])
      expect(entry.verifiers[0]!.verifiedAt?.toISOString()).to.equal('2026-12-14T16:25:22.000Z')
      expect(entry.explorerUrl).to.equal(`https://layerzeroscan.com/tx/${SEND_TX}`)
      expect(entry.source).to.equal('api')
    })

    it('counts optional DVNs from the configuration even when the API leaves out their optional flag', () => {
      const message = structuredClone(scan[0]!)
      for (const dvn of Object.values(message.verification!.dvn!.dvns!)) delete dvn.optional
      const entry = layerZeroVerification(message, SEND_TX)
      expect(entry.verifiers.filter((v) => !v.required)).to.have.length(3)
      expect(entry.verifiers.filter((v) => v.required)).to.have.length(2)
    })

    it('reads a message still at its DVNs as verifying, and one with none yet as sent', () => {
      const verifying = structuredClone(scan[0]!)
      verifying.status = { name: 'INFLIGHT' }
      verifying.verification!.dvn!.status = 'WAITING'
      const dvns = verifying.verification!.dvn!.dvns!
      for (const [i, key] of Object.keys(dvns).entries()) dvns[key]!.status = i === 0 ? 'SUCCEEDED' : 'WAITING'
      const entry = layerZeroVerification(verifying, SEND_TX)
      expect(entry.stage).to.equal('verifying')
      expect(entry.verifiers.filter((v) => v.status === 'pending')).to.have.length(4)

      const sent = structuredClone(verifying)
      for (const key of Object.keys(dvns)) delete sent.verification!.dvn!.dvns![key]
      expect(layerZeroVerification(sent, SEND_TX).stage).to.equal('sent')
    })

    it('keeps only the messages the chain saw going to the destination, matched by GUID', () => {
      const entries = mergeLayerZero([{ guid: LZ_TO_AVALANCHE, status: 'delivered' }], scan, SEND_TX)
      expect(entries.map((e) => e.messageId)).to.deep.equal([LZ_TO_AVALANCHE])
    })

    it('lets the chain decide stuck and delivered: a stuck message waits for manual execution whatever the API says', () => {
      const [stuck] = mergeLayerZero([{ guid: LZ_TO_BSC, status: 'stuck' }], scan, SEND_TX)
      expect(stuck).to.include({ stage: 'verified', manualExecution: true, source: 'api' })
      expect(isFinalVerification(stuck!)).to.equal(false)
    })

    it('reads at most verified while the chain reads the message in flight, even when the API reads it delivered', () => {
      const [entry] = mergeLayerZero([{ guid: LZ_TO_AVALANCHE, status: 'inFlight' }], scan, SEND_TX)
      expect(entry).to.include({ stage: 'verified', source: 'api' })
      expect(isFinalVerification(entry!)).to.equal(false)
    })

    it('reads a message the API does not list yet from the chain alone', () => {
      const [entry] = mergeLayerZero([{ guid: LZ_TO_BSC, status: 'inFlight' }], [], SEND_TX)
      expect(entry).to.deep.equal({
        adapter: 'layerZero',
        messageId: LZ_TO_BSC,
        stage: 'sent',
        verifiers: [],
        explorerUrl: `https://layerzeroscan.com/tx/${SEND_TX}`,
        source: 'chain',
      })
    })

    it('reads a missing or empty answer as no messages', () => {
      expect(layerZeroScanMessages(null)).to.deep.equal([])
      expect(layerZeroScanMessages({ message: 'not found' })).to.deep.equal([])
    })
  })

  describe('Chainlink CCIP', () => {
    it('pins the lane 2.0 CCIPMessageSent topic', () => {
      expect(CCIP_MESSAGE_SENT_V2).to.equal('0x371bc2ff0a006f4ef863b1d27a065d4e9f938b6d883eb154572b4aea593b32cc')
    })

    it('reads the message id our adapter sent to the destination selector from the receipt', () => {
      expect(ccipMessageIdsFromReceipt({ logs: CCIP_LOGS }, CHAINLINK_ADAPTER, PHAROS_SELECTOR)).to.deep.equal([
        CCIP_ID,
      ])
      expect(ccipMessageIdsFromReceipt({ logs: CCIP_LOGS }, CHAINLINK_ADAPTER, 1n)).to.deep.equal([])
      const other = '0x0000000000000000000000000000000000000001' as HexString
      expect(ccipMessageIdsFromReceipt({ logs: CCIP_LOGS }, other, PHAROS_SELECTOR)).to.deep.equal([])
    })

    it('finds a 1.x lane message id through the search by sender and destination selector', () => {
      const search = {
        data: [
          {
            messageId: CCIP_ID,
            sender: CHAINLINK_ADAPTER,
            destNetworkInfo: { chainSelector: PHAROS_SELECTOR.toString() },
          },
          { messageId: '0x01', sender: CHAINLINK_ADAPTER, destNetworkInfo: { chainSelector: '1' } },
        ],
      }
      expect(ccipMessageIdsFromSearch(search, CHAINLINK_ADAPTER, PHAROS_SELECTOR)).to.deep.equal([CCIP_ID])
    })

    it('reads a lane 2.0 message with its verifiers', () => {
      const entry = ccipVerification(fixture('ccip-message-success.json'), CCIP_ID)
      expect(entry).to.deep.equal({
        adapter: 'chainlink',
        messageId: CCIP_ID,
        stage: 'executed',
        verifiers: [
          {
            name: 'Committee Verifier (Default)',
            address: '0x2CaAfd3B4Cf606220580c885Bd2B448FB93dC03b',
            required: true,
            status: 'verified',
            verifiedAt: new Date('2026-12-14T16:35:38.757Z'),
          },
        ],
        optionalThreshold: 0,
        manualExecution: false,
        explorerUrl: `https://ccip.chain.link/msg/${CCIP_ID}`,
        source: 'api',
      })
      expect(isFinalVerification(entry)).to.equal(true)
    })

    it('maps every CCIP status to a stage, and a 1.x lane without verifiers to its stage alone', () => {
      const stageOf = (status: string) => ccipVerification({ status, verifiers: null }, CCIP_ID).stage
      expect(
        [
          'SENT',
          'SOURCE_FINALIZED',
          'COMMITTED',
          'BLESSED',
          'UNCONFIRMED',
          'VERIFYING',
          'VERIFIED',
          'SUCCESS',
          'FAILED',
        ].map(stageOf)
      ).to.deep.equal([
        'sent',
        'verifying',
        'verifying',
        'verifying',
        'verifying',
        'verifying',
        'verified',
        'executed',
        'failed',
      ])
      expect(stageOf('SOMETHING_NEW')).to.equal('unknown')
      expect(ccipVerification({ status: 'COMMITTED' }, CCIP_ID).verifiers).to.deep.equal([])
    })

    it('reads pending and unknown verifiers, an unplaced one as not required, and a failed message ready to execute', () => {
      const message: CcipMessage = {
        status: 'FAILED',
        readyForManualExecution: true,
        verifiers: {
          items: [
            { sourceAddress: '0x01', destAddress: null, metadata: null, isRequired: null, status: 'UNKNOWN' },
            {
              sourceAddress: '0x02',
              destAddress: '0x03',
              metadata: { name: 'B' },
              isRequired: true,
              status: 'PENDING',
            },
          ],
          optionalThreshold: 1,
        },
      }
      const entry = ccipVerification(message, CCIP_ID)
      expect(entry.verifiers).to.deep.equal([
        { name: 'B', address: '0x03', required: true, status: 'pending' },
        { address: '0x01', required: false, status: 'unknown' },
      ])
      expect(entry).to.include({ stage: 'failed', manualExecution: true, optionalThreshold: 1 })
      expect(isFinalVerification(entry)).to.equal(false)
    })

    describe('resolveChainlink', () => {
      const client = (logs: any[], selector = PHAROS_SELECTOR) =>
        ({
          getTransactionReceipt: async () => ({ logs }),
          readContract: async ({ functionName, args }: any) => {
            expect(functionName).to.equal('destinations')
            expect(args).to.deep.equal([6])
            return [selector, CHAINLINK_ADAPTER]
          },
        }) as any

      it('reads the id from the receipt and the report from the CCIP API, with no network in the test', async () => {
        const urls: string[] = []
        const entries = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client(CCIP_LOGS),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async (url) => {
            urls.push(url)
            return fixture('ccip-message-success.json')
          },
        })
        expect(urls).to.deep.equal([`https://api.ccip.chain.link/v2/messages/${CCIP_ID}`])
        expect(entries.map((e) => [e.messageId, e.stage])).to.deep.equal([[CCIP_ID, 'executed']])
      })

      it('searches by source transaction when the receipt holds no lane 2.0 event, and reads an unlisted id as sent', async () => {
        const urls: string[] = []
        const entries = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client([]),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async (url) => {
            urls.push(url)
            if (url.includes('sourceTransactionHash')) {
              return {
                data: [
                  {
                    messageId: CCIP_ID,
                    sender: CHAINLINK_ADAPTER,
                    destNetworkInfo: { chainSelector: PHAROS_SELECTOR.toString() },
                  },
                ],
              }
            }
            return null
          },
        })
        expect(urls[0]).to.equal(`https://api.ccip.chain.link/v2/messages?sourceTransactionHash=${SEND_TX}`)
        expect(entries).to.deep.equal([
          {
            adapter: 'chainlink',
            messageId: CCIP_ID,
            stage: 'sent',
            verifiers: [],
            explorerUrl: `https://ccip.chain.link/msg/${CCIP_ID}`,
            source: 'api',
          },
        ])
      })

      it('reads a wired route whose id the search does not list yet as sent with an error, so the query keeps reading', async () => {
        const entries = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client([]),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async () => ({ data: [] }),
        })
        expect(entries).to.deep.equal([
          { adapter: 'chainlink', stage: 'sent', verifiers: [], source: 'api', error: 'Message id not listed yet' },
        ])
        expect(isFinalVerification(entries[0]!)).to.equal(false)
      })

      it('names a failed chain read by what it read, never by the client message, which holds the RPC URL', async () => {
        const failing = {
          getTransactionReceipt: async () => {
            throw new Error('HTTP request failed. URL: https://rpc.example.org/SECRET_KEY')
          },
          readContract: async () => [PHAROS_SELECTOR, CHAINLINK_ADAPTER],
        } as any
        const read = resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: failing,
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async () => null,
        })
        await read.then(
          () => expect.fail('expected the read to fail'),
          (error: Error) => {
            expect(error.message).to.equal("Could not read the send transaction's receipt")
            expect(error.message).not.to.match(/https?:|SECRET_KEY/)
          }
        )
      })

      it('names a failed search by the API status, never its URL', async () => {
        const read = resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client([]),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async () => {
            throw new ApiStatusError(503)
          },
        })
        await read.then(
          () => expect.fail('expected the read to fail'),
          (error: Error) => expect(error.message).to.equal('CCIP API answered 503')
        )
      })

      it('leaves out a searched id that is not a bytes32, since it goes into a URL', () => {
        const search = {
          data: [
            { messageId: `${CCIP_ID}/../x`, sender: CHAINLINK_ADAPTER, destNetworkInfo: { chainSelector: '1' } },
            { messageId: CCIP_ID.slice(0, 40), sender: CHAINLINK_ADAPTER, destNetworkInfo: { chainSelector: '1' } },
            { messageId: CCIP_ID, sender: CHAINLINK_ADAPTER, destNetworkInfo: { chainSelector: '1' } },
          ],
        }
        expect(ccipMessageIdsFromSearch(search, CHAINLINK_ADAPTER, 1n)).to.deep.equal([CCIP_ID])
      })

      const pharosLog = (id: string) => ({
        topics: [CCIP_LOGS[1].topics[0], CCIP_LOGS[1].topics[1], CCIP_LOGS[1].topics[2], id],
      })
      const idOf = (i: number) => `0x${i.toString(16).padStart(64, '0')}` as HexString

      it('keeps the other messages when the CCIP API fails on one, which reads unknown with its error', async () => {
        const entries = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client([pharosLog(CCIP_ID), pharosLog(idOf(1))]),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async (url) => {
            if (url.endsWith(idOf(1))) throw new ApiStatusError(429)
            return fixture('ccip-message-success.json')
          },
        })
        expect(entries.map((e) => [e.messageId, e.stage, e.source, e.error])).to.deep.equal([
          [CCIP_ID, 'executed', 'api', undefined],
          [idOf(1), 'unknown', 'chain', 'CCIP API answered 429'],
        ])
      })

      it(`fetches at most ${MAX_CCIP_MESSAGES_PER_READ} messages per read and lists the rest as unknown`, async () => {
        const urls: string[] = []
        const count = MAX_CCIP_MESSAGES_PER_READ + 2
        const entries = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client(Array.from({ length: count }, (_, i) => pharosLog(idOf(i + 1)))),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson: async (url) => {
            urls.push(url)
            return null
          },
        })
        expect(urls).to.have.length(MAX_CCIP_MESSAGES_PER_READ)
        expect(entries).to.have.length(count)
        expect(entries.slice(MAX_CCIP_MESSAGES_PER_READ).map((e) => e.stage)).to.deep.equal(['unknown', 'unknown'])
      })

      it('gives no entry when the adapter is not wired to the destination or not deployed', async () => {
        const getJson = async () => {
          throw new Error('no request expected')
        }
        const unwired = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client(CCIP_LOGS, 0n),
          sourceAdapters: [CHAINLINK_ADAPTER],
          getJson,
        })
        expect(unwired).to.deep.equal([])
        const none = await resolveChainlink({
          toCentrifugeId: 6,
          sendTxHash: SEND_TX,
          sourceClient: client(CCIP_LOGS),
          sourceAdapters: [],
          getJson,
        })
        expect(none).to.deep.equal([])
      })
    })
  })
})

// `ChainlinkAdapter.destinations` is the public getter of `mapping(uint16 => ChainlinkDestination)` in
// `src/adapters/ChainlinkAdapter.sol`; the local fragment reads its first two values on every version.
describe('CHAINLINK_ADAPTER_ABI', () => {
  const destinations = (abi: Abi) => {
    const item = getAbiItem({ abi, name: 'destinations' })
    if (!item || item.type !== 'function') throw new Error('destinations is missing')
    return item
  }

  it('declares destinations(uint16) as a view returning the chain selector and the remote adapter', () => {
    const item = destinations(CHAINLINK_ADAPTER_ABI)
    expect(formatAbiItem(item)).to.equal('destinations(uint16)')
    expect(item.stateMutability).to.equal('view')
    expect(item.outputs.map((o) => o.type)).to.deep.equal(['uint64', 'address'])
  })

  for (const [version, abis] of [
    ['v3.2', GENERATED_ABIS_V3_2],
    ['v3.3', GENERATED_ABIS_V3_3],
  ] as const) {
    it(`matches the address book ${version} ChainlinkAdapter in signature, mutability and leading outputs`, () => {
      const book = destinations(abis.ChainlinkAdapter as Abi)
      expect(formatAbiItem(book)).to.equal('destinations(uint16)')
      expect(book.stateMutability).to.equal('view')
      expect(book.outputs.slice(0, 2).map((o) => o.type)).to.deep.equal(['uint64', 'address'])
    })
  }

  it('encodes with the selector foundry computes and reads a v3.3 answer, requestedFinality left out', () => {
    // `cast sig 'destinations(uint16)'`
    expect(encodeFunctionData({ abi: CHAINLINK_ADAPTER_ABI, functionName: 'destinations', args: [6] })).to.match(
      /^0x51690517/
    )
    const v33 = GENERATED_ABIS_V3_3.ChainlinkAdapter as Abi
    const answer = encodeFunctionResult({
      abi: v33,
      functionName: 'destinations',
      result: [PHAROS_SELECTOR, CHAINLINK_ADAPTER, '0x00000000'],
    })
    const [selector, adapter] = decodeFunctionResult({
      abi: CHAINLINK_ADAPTER_ABI,
      functionName: 'destinations',
      data: answer,
    })
    expect(selector).to.equal(PHAROS_SELECTOR)
    expect(adapter).to.equal(CHAINLINK_ADAPTER)
  })
})

describe('nextVerificationReadDelay', () => {
  it('waits 15 seconds while reads succeed, doubles per failed read up to 5 minutes, and ends after 10 failed reads', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(nextVerificationReadDelay)).to.deep.equal([
      15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000,
    ])
    expect(nextVerificationReadDelay(10)).to.equal(null)
  })
})
