import {
  BaseError,
  decodeFunctionResult,
  encodeFunctionData,
  getContractError,
  hexToBigInt,
  numberToHex,
  RawContractError,
  type Abi,
  type Log,
  type PublicClient,
} from 'viem'
import type { HexString } from '../types/index.js'

export const MIN_SIMULATION_BLOCK_GAS = 30_000_000n

type SimulatedCall =
  | { to: HexString; data?: HexString; value?: bigint }
  | { to: HexString; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint }

export type SimulatedCallResult = {
  status: 'success' | 'failure'
  data: HexString
  gasUsed: bigint
  logs?: Log[]
  result?: unknown
  error?: Error
}

type CallFrame = {
  to?: HexString
  gasUsed?: HexString
  output?: HexString
  error?: string
  calls?: CallFrame[]
  logs?: { address: HexString; topics: HexString[]; data: HexString; position?: HexString | number }[]
}

const withoutSimulateV1 = new WeakSet<PublicClient>()
const withoutTraceCallMany = new WeakSet<PublicClient>()

export function withoutRpcUrls(message: string): string {
  return message.replace(/https?:\/\/\S+/g, '<rpc url>')
}

export async function simulateCalls(
  client: PublicClient,
  { account, calls }: { account: HexString; calls: readonly SimulatedCall[] }
): Promise<{ results: SimulatedCallResult[] }> {
  const { gasLimit } = await client.getBlock()
  const blockGas = gasLimit > MIN_SIMULATION_BLOCK_GAS ? gasLimit : MIN_SIMULATION_BLOCK_GAS
  if (!withoutSimulateV1.has(client)) {
    try {
      const [block] = await client.simulateBlocks({
        blocks: [
          {
            blockOverrides: { gasLimit: blockGas },
            calls: calls.map((call) => ({ ...call, account })) as any,
          },
        ],
      })
      return { results: [...block!.calls] as SimulatedCallResult[] }
    } catch (error) {
      if (!lacksSimulateV1(error)) throw unsimulated('eth_simulateV1 failed', error)
      withoutSimulateV1.add(client)
    }
  }
  return { results: await traceCalls(client, account, calls, blockGas) }
}

function lacksSimulateV1(error: unknown): boolean {
  return lacksMethod(error, 'eth_simulateV1')
}

function lacksMethod(error: unknown, method: string): boolean {
  if (!(error instanceof BaseError)) return false
  const unsupported = error.walk((cause) => {
    const { code, details } = cause as { code?: number; details?: string }
    return code === -32601 || code === -32004 || (details ?? '').includes(method)
  })
  return unsupported !== null
}

async function traceCalls(
  client: PublicClient,
  account: HexString,
  calls: readonly SimulatedCall[],
  blockGas: bigint
): Promise<SimulatedCallResult[]> {
  const transactions = calls.map((call) => ({
    from: account,
    to: call.to,
    data: callData(call),
    ...(call.value ? { value: numberToHex(call.value) } : {}),
  }))
  if (!withoutTraceCallMany.has(client)) {
    try {
      const traced: unknown = await client.request({
        method: 'debug_traceCallMany',
        params: [
          [{ transactions, blockOverride: { gasLimit: numberToHex(blockGas) } }],
          { blockNumber: 'latest' },
          { tracer: 'callTracer', tracerConfig: { withLog: true } },
        ],
      } as any)
      const frames = ((traced as unknown[][])[0] ?? []).map(
        (item) => ((item as { result?: CallFrame }).result ?? item) as CallFrame
      )
      return frames.map((frame, index) => resultOf(frame, calls[index]!))
    } catch (error) {
      if (!lacksMethod(error, 'debug_traceCallMany')) throw unsimulated('debug_traceCallMany failed', error)
      withoutTraceCallMany.add(client)
    }
  }
  if (calls.length > 1) {
    throw new Error(
      `this RPC supports neither eth_simulateV1 nor debug_traceCallMany, and debug_traceCall cannot carry the ${calls.length - 1} earlier call(s) into the last one`
    )
  }
  let frame: unknown
  try {
    frame = await client.request({
      method: 'debug_traceCall',
      params: [
        transactions[0],
        'latest',
        { tracer: 'callTracer', tracerConfig: { withLog: true }, blockOverrides: { gasLimit: numberToHex(blockGas) } },
      ],
    } as any)
  } catch (error) {
    throw unsimulated('this RPC supports none of eth_simulateV1, debug_traceCallMany and debug_traceCall', error)
  }
  return [resultOf(frame as CallFrame, calls[0]!)]
}

function unsimulated(reason: string, error: unknown): Error {
  const original = error instanceof Error ? error : new Error(String(error))
  const cause = new Error(withoutRpcUrls(original.message))
  cause.name = original.name
  return new Error(`${reason}: ${cause.message}`, { cause })
}

function callData(call: SimulatedCall): HexString {
  if ('abi' in call) {
    return encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args as unknown[] })
  }
  return call.data ?? '0x'
}

function resultOf(frame: CallFrame, call: SimulatedCall): SimulatedCallResult {
  const data = frame.output ?? '0x'
  const gasUsed = frame.gasUsed ? hexToBigInt(frame.gasUsed) : 0n
  const abi = 'abi' in call ? call.abi : []
  const functionName = 'abi' in call ? call.functionName : '<unknown>'
  if (frame.error) {
    const error = getContractError(new RawContractError({ data }), {
      abi,
      address: call.to,
      args: 'abi' in call ? call.args : undefined,
      functionName,
    })
    return { status: 'failure', data, gasUsed, error }
  }
  const result = 'abi' in call ? decodeFunctionResult({ abi, functionName, data }) : undefined
  return { status: 'success', data, gasUsed, logs: logsOf(frame), ...(result === undefined ? {} : { result }) }
}

function logsOf(frame: CallFrame): Log[] {
  if (frame.error) return []
  const logs = frame.logs ?? []
  const subcalls = frame.calls ?? []
  const at = (log: (typeof logs)[number]) => (log.position === undefined ? 0 : Number(log.position))
  const ordered: Log[] = []
  for (let index = 0; index <= subcalls.length; index++) {
    for (const log of logs.filter((entry) => at(entry) === index)) {
      ordered.push({ address: log.address, topics: log.topics, data: log.data } as unknown as Log)
    }
    if (index < subcalls.length) ordered.push(...logsOf(subcalls[index]!))
  }
  return ordered
}
