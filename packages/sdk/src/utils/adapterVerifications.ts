import { pad, parseAbi, toEventSelector, type PublicClient, type TransactionReceipt } from 'viem'
import type { HexString } from '../types/index.js'
import type { LayerZeroDelivery } from './layerZeroDelivery.js'

/**
 * Where one adapter's leg of a cross-chain message stands:
 *
 * - `sent`: sent on the source chain, no verifier has acted yet.
 * - `verifying`: verifiers are at work (LayerZero DVNs, CCIP verifiers or commit and blessing on a CCIP 1.x lane).
 * - `verified`: verified on the destination, not executed. With `manualExecution` the execution reverted or is due.
 * - `executed`: executed on the destination. This says the bridge delivered it, not that the protocol accepted it.
 * - `failed`: the bridge reports a failure.
 * - `unknown`: the stage could not be read.
 */
export type AdapterVerificationStage = 'sent' | 'verifying' | 'verified' | 'executed' | 'failed' | 'unknown'

/** Where one verifier stands on a message: `unknown` when the bridge cannot tell. */
export type AdapterVerifierStatus = 'pending' | 'verified' | 'failed' | 'unknown'

/** One verifier of a message: a LayerZero DVN or a CCIP verifier. */
export type AdapterVerifier = {
  name?: string
  /** The verifier's address on the destination chain, where it verifies. */
  address?: HexString
  /**
   * Whether the destination needs this verifier. One that is not required counts towards `optionalThreshold`; a
   * verifier the bridge does not list in the lane's configuration reads `false`.
   */
  required: boolean
  status: AdapterVerifierStatus
  verifiedAt?: Date
}

/** One adapter's leg of a message, as its bridge reports it. */
export type AdapterVerification = {
  /** The indexer's adapter name, e.g. `layerZero` or `chainlink`. */
  adapter: string
  /** The bridge's own id for the message: the LayerZero GUID or the CCIP message id. */
  messageId?: HexString
  stage: AdapterVerificationStage
  /** Required verifiers first, in the order the lane's configuration lists them. */
  verifiers: AdapterVerifier[]
  /** How many of the verifiers that are not required must verify. */
  optionalThreshold?: number
  /** Whether the message waits for someone to execute it on the destination by hand. */
  manualExecution?: boolean
  explorerUrl?: string
  /**
   * `api` when the bridge's API answered for this message, `chain` when only the chains were read, `none` when nothing
   * could be read (see `error`).
   */
  source: 'api' | 'chain' | 'none'
  /**
   * Why the leg could not be read in full, when it could not: a fixed text per failure, such as `CCIP API answered
   * 429`, never a URL or a client's own message.
   */
  error?: string
}

/** A GET of a public JSON endpoint: the parsed body, or `null` on a 404. */
export type JsonGet = (url: string) => Promise<unknown>

/**
 * A public API that answered with an error status. Its message holds the status alone: the URL stays out of
 * everything an entry can show.
 * @internal
 */
export class ApiStatusError extends Error {
  constructor(readonly status: number) {
    super(`answered ${status}`)
    this.name = 'ApiStatusError'
  }
}

/**
 * A read that failed, with a fixed text safe to show. A viem error's message names the RPC URL, which can carry a key,
 * so a chain read's failure is replaced by one of these rather than passed on.
 * @internal
 */
export class VerificationReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VerificationReadError'
  }
}

/** @internal */
export async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (res.status === 404) return null
  if (!res.ok) throw new ApiStatusError(res.status)
  return res.json()
}

/** The text an entry shows for a failed call to `api`: its status when it answered, else that it was not reached. */
export function apiFailureText(api: string, error: unknown): string {
  return error instanceof ApiStatusError ? `${api} answered ${error.status}` : `Could not reach ${api}`
}

/** The text an entry shows for any failure: a {@link VerificationReadError}'s own, else `fallback`. */
export function safeFailureText(error: unknown, fallback: string): string {
  return error instanceof VerificationReadError ? error.message : fallback
}

/** Runs a chain read, replacing its failure, whose message names the RPC URL, with `text`. */
async function chainRead<T>(text: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch {
    throw new VerificationReadError(text)
  }
}

/** @internal */
export const LAYER_ZERO_SCAN_API = 'https://scan.layerzero-api.com/v1'
/** @internal */
export const CCIP_API = 'https://api.ccip.chain.link/v2'

/** How often a query re-reads while every entry reads without an error. */
export const VERIFICATION_POLL_INTERVAL = 15_000
/** The longest wait between reads after failed ones. */
export const VERIFICATION_MAX_BACKOFF = 300_000
/** Consecutive failed reads after which a query ends with its last answer. */
export const VERIFICATION_MAX_FAILED_READS = 10

/** Whether a read had a leg it could not read in full: one of its entries carries an `error`. */
export function isFailedVerificationRead(entries: readonly AdapterVerification[]): boolean {
  return entries.some((entry) => entry.error !== undefined)
}

/**
 * The wait before the next read after `failedReads` consecutive failed ones: 15 seconds, doubled per failed read up to
 * 5 minutes, or `null` once {@link VERIFICATION_MAX_FAILED_READS} have failed in a row and the query ends.
 */
export function nextVerificationReadDelay(failedReads: number): number | null {
  if (failedReads >= VERIFICATION_MAX_FAILED_READS) return null
  return Math.min(VERIFICATION_POLL_INTERVAL * 2 ** failedReads, VERIFICATION_MAX_BACKOFF)
}

/** Whether an entry can still change; a query re-reads until none can. */
export function isFinalVerification(verification: AdapterVerification): boolean {
  return (verification.stage === 'executed' || verification.stage === 'failed') && !verification.manualExecution
}

// --- LayerZero ---

type LzDvn = { status?: string; blockTimestamp?: number; optional?: boolean }
type LzInboundConfig = {
  requiredDVNs?: string[]
  requiredDVNNames?: string[]
  optionalDVNs?: string[]
  optionalDVNNames?: string[]
  optionalDVNThreshold?: number
}
/** @internal */
export type LayerZeroScanMessage = {
  pathway?: { srcEid?: number; dstEid?: number; nonce?: number }
  guid?: string
  status?: { name?: string }
  verification?: { dvn?: { dvns?: Record<string, LzDvn>; status?: string } }
  config?: { error?: boolean; inboundConfig?: LzInboundConfig }
}

const LZ_DVN_STATUS: Record<string, AdapterVerifierStatus> = {
  SUCCEEDED: 'verified',
  FAILED: 'failed',
  WAITING: 'pending',
  VALIDATING_TX: 'pending',
}

const LZ_FAILED = new Set([
  'FAILED',
  'BLOCKED',
  'APPLICATION_BURNED',
  'APPLICATION_SKIPPED',
  'UNRESOLVABLE_COMMAND',
  'MALFORMED_COMMAND',
])

/** The messages of a LayerZero Scan `messages/tx` answer. */
export function layerZeroScanMessages(body: unknown): LayerZeroScanMessage[] {
  const data = (body as { data?: unknown } | null)?.data
  return Array.isArray(data) ? (data as LayerZeroScanMessage[]) : []
}

/**
 * A LayerZero Scan message as an adapter verification. Whether a DVN is required comes from the destination's inbound
 * configuration, never from the per-DVN `optional` flag, which the API leaves out for some DVNs; the flag is read only
 * when the API returns no configuration.
 */
export function layerZeroVerification(message: LayerZeroScanMessage, sendTxHash: HexString): AdapterVerification {
  const dvns = message.verification?.dvn?.dvns ?? {}
  const statusOf = (address: string) => {
    const entry = Object.entries(dvns).find(([key]) => key.toLowerCase() === address.toLowerCase())?.[1]
    return entry
  }
  const verifier = (address: string, name: string | undefined, required: boolean): AdapterVerifier => {
    const dvn = statusOf(address)
    const status = dvn?.status ? (LZ_DVN_STATUS[dvn.status] ?? 'unknown') : 'pending'
    return {
      ...(name ? { name } : {}),
      address: address.toLowerCase() as HexString,
      required,
      status,
      ...(status === 'verified' && dvn?.blockTimestamp ? { verifiedAt: new Date(dvn.blockTimestamp * 1000) } : {}),
    }
  }
  const config = message.config?.inboundConfig
  let verifiers: AdapterVerifier[]
  if (config && (config.requiredDVNs?.length || config.optionalDVNs?.length)) {
    const listed = [
      ...(config.requiredDVNs ?? []).map((address, i) => verifier(address, config.requiredDVNNames?.[i], true)),
      ...(config.optionalDVNs ?? []).map((address, i) => verifier(address, config.optionalDVNNames?.[i], false)),
    ]
    const known = new Set(listed.map((v) => v.address))
    const unlisted = Object.keys(dvns)
      .filter((address) => !known.has(address.toLowerCase() as HexString))
      .map((address) => verifier(address, undefined, false))
    verifiers = [...listed, ...unlisted]
  } else {
    verifiers = Object.entries(dvns)
      .map(([address, dvn]) => verifier(address, undefined, dvn.optional !== true))
      .sort((a, b) => Number(b.required) - Number(a.required))
  }

  const name = message.status?.name ?? ''
  const dvnStatus = message.verification?.dvn?.status
  let stage: AdapterVerificationStage
  if (name === 'DELIVERED') stage = 'executed'
  else if (LZ_FAILED.has(name)) stage = 'failed'
  else if (name === 'PAYLOAD_STORED' || dvnStatus === 'SUCCEEDED') stage = 'verified'
  else if (verifiers.some((v) => v.status === 'verified') || dvnStatus === 'VALIDATING_TX') stage = 'verifying'
  else if (name === 'INFLIGHT' || name === 'CONFIRMING' || name === '') stage = 'sent'
  else stage = 'unknown'

  const threshold = config?.optionalDVNThreshold
  return {
    adapter: 'layerZero',
    ...(message.guid ? { messageId: message.guid as HexString } : {}),
    stage,
    verifiers,
    ...(threshold !== undefined ? { optionalThreshold: threshold } : {}),
    ...(name === 'PAYLOAD_STORED' ? { manualExecution: true } : {}),
    explorerUrl: `https://layerzeroscan.com/tx/${sendTxHash}`,
    source: 'api',
  }
}

const DELIVERY_STAGE: Record<LayerZeroDelivery['status'], AdapterVerificationStage> = {
  delivered: 'executed',
  inFlight: 'sent',
  stuck: 'verified',
  skipped: 'failed',
}

/**
 * One entry per LayerZero message the transaction sent to the destination, from the on-chain deliveries
 * (`layerZeroDeliveries`, which picks the destination by its endpoint id) and the LayerZero Scan answer, matched by
 * GUID. The chain decides whether a message was delivered or is stuck: a stuck one is `verified` with `manualExecution`,
 * whatever the API says, and one the chain still reads in flight is at most `verified`, even when the API reads it
 * delivered, so the query keeps reading until the chain shows the delivery.
 */
export function mergeLayerZero(
  deliveries: readonly Pick<LayerZeroDelivery, 'guid' | 'status'>[],
  scan: readonly LayerZeroScanMessage[],
  sendTxHash: HexString
): AdapterVerification[] {
  return deliveries.map((delivery) => {
    const message = scan.find((m) => m.guid?.toLowerCase() === delivery.guid.toLowerCase())
    const base: AdapterVerification = message
      ? layerZeroVerification(message, sendTxHash)
      : {
          adapter: 'layerZero',
          messageId: delivery.guid,
          stage: DELIVERY_STAGE[delivery.status],
          verifiers: [],
          explorerUrl: `https://layerzeroscan.com/tx/${sendTxHash}`,
          source: 'chain',
        }
    if (delivery.status === 'delivered') return { ...base, stage: 'executed', manualExecution: false }
    if (delivery.status === 'stuck') return { ...base, stage: 'verified', manualExecution: true }
    if (delivery.status === 'skipped') return { ...base, stage: 'failed', manualExecution: false }
    return base.stage === 'executed' ? { ...base, stage: 'verified' } : base
  })
}

// --- Chainlink CCIP ---

/**
 * The CCIP lane 2.0 OnRamp's send event, every id it carries indexed. On a 1.x lane the OnRamp emits another event and
 * the message id is found through the CCIP API's search instead.
 */
export const CCIP_MESSAGE_SENT_V2 = toEventSelector(
  'CCIPMessageSent(uint64,address,bytes32,address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[])'
)

/**
 * The one `ChainlinkAdapter` read: the CCIP chain selector a destination is wired to. v3.3 adds `requestedFinality` as
 * a third value, which this two-value signature reads past.
 */
export const CHAINLINK_ADAPTER_ABI = parseAbi([
  'function destinations(uint16 centrifugeId) view returns (uint64 chainSelector, address addr)',
])

/** The ids of the CCIP lane 2.0 messages `sender` sent to `destChainSelector` in `receipt`, in log order. */
export function ccipMessageIdsFromReceipt(
  receipt: Pick<TransactionReceipt, 'logs'>,
  sender: HexString,
  destChainSelector: bigint
): HexString[] {
  const selectorTopic = pad(`0x${destChainSelector.toString(16)}`, { size: 32 }).toLowerCase()
  const senderTopic = pad(sender, { size: 32 }).toLowerCase()
  return receipt.logs
    .filter(
      (log) =>
        log.topics[0]?.toLowerCase() === CCIP_MESSAGE_SENT_V2 &&
        log.topics[1]?.toLowerCase() === selectorTopic &&
        log.topics[2]?.toLowerCase() === senderTopic &&
        log.topics[3] !== undefined
    )
    .map((log) => log.topics[3] as HexString)
}

type CcipSearchItem = {
  messageId?: string
  sender?: string
  destNetworkInfo?: { chainSelector?: string }
}

const CCIP_MESSAGE_ID = /^0x[0-9a-fA-F]{64}$/

/** The most CCIP messages of one transaction and destination read per poll; one send carries one per adapter. */
export const MAX_CCIP_MESSAGES_PER_READ = 8

/**
 * The ids a CCIP API search by source transaction lists for `sender` and the destination selector. An id that is not
 * a bytes32 is left out, since it goes into a URL.
 */
export function ccipMessageIdsFromSearch(body: unknown, sender: HexString, destChainSelector: bigint): HexString[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []
  return (data as CcipSearchItem[])
    .filter(
      (item) =>
        item.sender?.toLowerCase() === sender.toLowerCase() &&
        item.destNetworkInfo?.chainSelector === destChainSelector.toString() &&
        typeof item.messageId === 'string' &&
        CCIP_MESSAGE_ID.test(item.messageId)
    )
    .map((item) => item.messageId as HexString)
}

type CcipVerifier = {
  sourceAddress?: string
  destAddress?: string | null
  metadata?: { name?: string } | null
  isRequired?: boolean | null
  status?: string
  verification?: { timestamp?: string } | null
}
/** @internal */
export type CcipMessage = {
  messageId?: string
  status?: string
  readyForManualExecution?: boolean
  verifiers?: { items?: CcipVerifier[]; optionalThreshold?: number } | null
}

const CCIP_STAGE: Record<string, AdapterVerificationStage> = {
  SENT: 'sent',
  SOURCE_FINALIZED: 'verifying',
  COMMITTED: 'verifying',
  BLESSED: 'verifying',
  UNCONFIRMED: 'verifying',
  VERIFYING: 'verifying',
  VERIFIED: 'verified',
  SUCCESS: 'executed',
  FAILED: 'failed',
}

const CCIP_VERIFIER_STATUS: Record<string, AdapterVerifierStatus> = {
  COMPLETED: 'verified',
  PENDING: 'pending',
  UNKNOWN: 'unknown',
}

/**
 * A CCIP API message as an adapter verification. A 1.x lane has no verifiers; its commit and blessing read as
 * `verifying`. A verifier the API cannot place (`isRequired: null`) reads as not required.
 */
export function ccipVerification(message: CcipMessage, messageId: HexString): AdapterVerification {
  const items = message.verifiers?.items ?? []
  const verifiers: AdapterVerifier[] = items
    .map((item) => {
      const status = CCIP_VERIFIER_STATUS[item.status ?? ''] ?? 'unknown'
      const address = item.destAddress ?? item.sourceAddress
      const timestamp = item.verification?.timestamp
      return {
        ...(item.metadata?.name ? { name: item.metadata.name } : {}),
        ...(address ? { address: address as HexString } : {}),
        required: item.isRequired === true,
        status,
        ...(status === 'verified' && timestamp ? { verifiedAt: new Date(timestamp) } : {}),
      }
    })
    .sort((a, b) => Number(b.required) - Number(a.required))
  const threshold = message.verifiers?.optionalThreshold
  return {
    adapter: 'chainlink',
    messageId,
    stage: CCIP_STAGE[message.status ?? ''] ?? 'unknown',
    verifiers,
    ...(threshold !== undefined ? { optionalThreshold: threshold } : {}),
    manualExecution: message.readyForManualExecution === true,
    explorerUrl: `https://ccip.chain.link/msg/${messageId}`,
    source: 'api',
  }
}

/** What a resolver gets: the two chains' clients and our adapter addresses on each, by indexer name. */
export type AdapterResolverInput = {
  toCentrifugeId: number
  sendTxHash: HexString
  sourceClient: PublicClient
  sourceAdapters: readonly HexString[]
  getJson: JsonGet
}

/**
 * The CCIP messages our Chainlink adapters sent to the destination in `sendTxHash`, each with the CCIP API's report. The
 * message id is read from the send receipt (lane 2.0), else from the CCIP API's search by source transaction (lane
 * 1.x). A message the API does not list yet reads `sent`, and so does a wired route whose message id the search does
 * not list yet, with an `error` saying so. A transaction that sent nothing over a wired route can only be told apart
 * from one the search has not caught up with by waiting, which the query's failure bound ends. Each message is fetched
 * on its own: one the API fails on reads `unknown` with its `error`, the others are kept. At most
 * {@link MAX_CCIP_MESSAGES_PER_READ} are fetched; the rest read `unknown`. A failed chain read or search throws a
 * {@link VerificationReadError} whose message names what failed, never the client's message.
 */
export async function resolveChainlink(input: AdapterResolverInput): Promise<AdapterVerification[]> {
  const { sourceClient, sourceAdapters, sendTxHash, toCentrifugeId, getJson: get } = input
  if (sourceAdapters.length === 0) return []
  const [receipt, wired] = await Promise.all([
    chainRead("Could not read the send transaction's receipt", () =>
      sourceClient.getTransactionReceipt({ hash: sendTxHash })
    ),
    chainRead('Could not read the Chainlink adapter', () =>
      Promise.all(
        sourceAdapters.map(async (adapter) => {
          const [chainSelector] = await sourceClient.readContract({
            address: adapter,
            abi: CHAINLINK_ADAPTER_ABI,
            functionName: 'destinations',
            args: [toCentrifugeId],
          })
          return { adapter, chainSelector }
        })
      )
    ),
  ])
  const routes = wired.filter((route) => route.chainSelector !== 0n)
  if (routes.length === 0) return []
  let ids = routes.flatMap((route) => ccipMessageIdsFromReceipt(receipt, route.adapter, route.chainSelector))
  // Where the id came from: the receipt is the chain, the search is the API.
  let idSource: AdapterVerification['source'] = 'chain'
  if (ids.length === 0) {
    let search: unknown
    try {
      search = await get(`${CCIP_API}/messages?sourceTransactionHash=${sendTxHash}`)
    } catch (error) {
      throw new VerificationReadError(apiFailureText('CCIP API', error))
    }
    ids = routes.flatMap((route) => ccipMessageIdsFromSearch(search, route.adapter, route.chainSelector))
    idSource = 'api'
  }
  if (ids.length === 0) {
    // The search lists a 1.x lane message some time after the send; until then the message reads `sent`, not final.
    return [
      {
        adapter: 'chainlink',
        stage: 'sent',
        verifiers: [],
        source: 'api',
        error: 'Message id not listed yet',
      },
    ]
  }
  const unique = [...new Set(ids.map((id) => id.toLowerCase() as HexString))]
  const entryOf = (messageId: HexString, stage: AdapterVerificationStage, error?: string): AdapterVerification => ({
    adapter: 'chainlink',
    messageId,
    stage,
    verifiers: [],
    explorerUrl: `https://ccip.chain.link/msg/${messageId}`,
    source: idSource,
    ...(error ? { error } : {}),
  })
  return Promise.all(
    unique.map(async (messageId, i) => {
      if (i >= MAX_CCIP_MESSAGES_PER_READ) {
        return entryOf(messageId, 'unknown', `Not read: more than ${MAX_CCIP_MESSAGES_PER_READ} CCIP messages`)
      }
      try {
        const body = (await get(`${CCIP_API}/messages/${messageId}`)) as CcipMessage | null
        return body ? ccipVerification(body, messageId) : entryOf(messageId, 'sent')
      } catch (error) {
        return entryOf(messageId, 'unknown', apiFailureText('CCIP API', error))
      }
    })
  )
}
