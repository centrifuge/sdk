import { expect } from 'chai'
import sinon from 'sinon'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  custom,
  encodeFunctionData,
  HttpRequestError,
  TimeoutError,
  parseAbi,
  RpcRequestError,
  type PublicClient,
} from 'viem'
import { MIN_SIMULATION_BLOCK_GAS, simulateCalls, withoutRpcUrls } from './simulateCalls.js'

const account = '0xc1A929CBc122Ddb8794287D05Bf890E41f23c8cb'
const to = '0x25f4dA387f8154E78763Cac7e545a776c4D245C6'

function client(gasLimit: bigint) {
  const simulateBlocks = sinon.stub().resolves([{ calls: [{ status: 'success', data: '0x', gasUsed: 2_116_637n }] }])
  return { client: { getBlock: async () => ({ gasLimit }), simulateBlocks } as unknown as PublicClient, simulateBlocks }
}

describe('simulateCalls', () => {
  it('raises a 3M small block (HyperEVM) to the big-block limit, so a heavy call is not starved of gas in simulation', async () => {
    const { client: small, simulateBlocks } = client(3_000_000n)
    await simulateCalls(small, { account, calls: [{ to, data: '0x1234' }] })
    const [block] = simulateBlocks.firstCall.args[0].blocks
    expect(block.blockOverrides.gasLimit).to.equal(MIN_SIMULATION_BLOCK_GAS)
  })

  it("keeps a chain's own block gas limit when it is above the floor", async () => {
    const { client: large, simulateBlocks } = client(45_000_000n)
    await simulateCalls(large, { account, calls: [{ to, data: '0x1234' }] })
    expect(simulateBlocks.firstCall.args[0].blocks[0].blockOverrides.gasLimit).to.equal(45_000_000n)
  })

  it('sends only the given calls, each from the account, with no call of its own added', async () => {
    const { client: small, simulateBlocks } = client(3_000_000n)
    const { results } = await simulateCalls(small, {
      account,
      calls: [
        { to, data: '0x1234', value: 1n },
        { to, data: '0x5678' },
      ],
    })
    expect(simulateBlocks.firstCall.args[0].blocks[0].calls).to.deep.equal([
      { to, data: '0x1234', value: 1n, account },
      { to, data: '0x5678', account },
    ])
    expect(results).to.deep.equal([{ status: 'success', data: '0x', gasUsed: 2_116_637n }])
  })
})

const SIMULATE_BODY = { method: 'eth_simulateV1', params: [] }
const ALCHEMY_REFUSAL = new RpcRequestError({
  body: SIMULATE_BODY,
  url: 'https://pharos-mainnet.example/v2/key',
  error: { code: -32600, message: 'eth_simulateV1 is not available on the PHAROS_MAINNET.' },
})
const METHOD_NOT_FOUND = new RpcRequestError({
  body: SIMULATE_BODY,
  url: 'https://rpc.pharos.example',
  error: { code: -32601, message: 'method error; invalid method' },
})
const TOPIC = `0x${'aa'.repeat(32)}`

function tracingClient(refusal: Error, traced: unknown) {
  const simulateBlocks = sinon.stub().rejects(refusal)
  const request = sinon.stub().resolves(traced)
  return {
    client: { getBlock: async () => ({ gasLimit: 3_000_000n }), simulateBlocks, request } as unknown as PublicClient,
    simulateBlocks,
    request,
  }
}

function log(address: string, data: string, position: number) {
  return { address, topics: [TOPIC], data, position: `0x${position.toString(16)}` }
}

describe('simulateCalls on an RPC without eth_simulateV1', () => {
  it("replays the calls in order with debug_traceCallMany when the RPC says it lacks eth_simulateV1 (Alchemy's Pharos)", async () => {
    const { client: pharos, request } = tracingClient(ALCHEMY_REFUSAL, [
      [
        { gasUsed: '0x5208', output: '0x01' },
        { gasUsed: '0x61a8', output: '0x02' },
      ],
    ])

    const { results } = await simulateCalls(pharos, {
      account,
      calls: [
        { to, data: '0x1234', value: 7n },
        { to, data: '0x5678' },
      ],
    })

    const { method, params } = request.firstCall.args[0]
    expect(method).to.equal('debug_traceCallMany')
    expect(params[0]).to.deep.equal([
      {
        transactions: [
          { from: account, to, data: '0x1234', value: '0x7' },
          { from: account, to, data: '0x5678' },
        ],
        blockOverride: { gasLimit: `0x${MIN_SIMULATION_BLOCK_GAS.toString(16)}` },
      },
    ])
    expect(params[2]).to.deep.equal({ tracer: 'callTracer', tracerConfig: { withLog: true } })
    expect(results).to.deep.equal([
      { status: 'success', data: '0x01', gasUsed: 21_000n, logs: [] },
      { status: 'success', data: '0x02', gasUsed: 25_000n, logs: [] },
    ])
  })

  it('recognises the refusal through a real viem client, as the app sees it', async () => {
    const methods: string[] = []
    const viemClient = createPublicClient({
      transport: custom({
        async request({ method }) {
          methods.push(method)
          if (method === 'eth_getBlockByNumber') return { gasLimit: '0x2dc6c0', number: '0x1', transactions: [] }
          if (method === 'eth_simulateV1') {
            throw Object.assign(new Error('eth_simulateV1 is not available on the PHAROS_MAINNET.'), { code: -32600 })
          }
          if (method === 'debug_traceCallMany') return [[{ gasUsed: '0x5208', output: '0x' }]]
          throw new Error(`unexpected ${method}`)
        },
      }),
    }) as unknown as PublicClient

    const { results } = await simulateCalls(viemClient, { account, calls: [{ to, data: '0x1234' }] })

    expect(methods).to.deep.equal(['eth_getBlockByNumber', 'eth_simulateV1', 'debug_traceCallMany'])
    expect(results[0]!.gasUsed).to.equal(21_000n)
  })

  it('falls back the same way when the RPC answers method not found for eth_simulateV1', async () => {
    const { client: pharos, request } = tracingClient(METHOD_NOT_FOUND, [
      [{ result: { gasUsed: '0x1', output: '0x' } }],
    ])

    const { results } = await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(request.calledOnce).to.equal(true)
    expect(results[0]!.status).to.equal('success')
  })

  it('stops asking for eth_simulateV1 on a client that has refused it once', async () => {
    const {
      client: pharos,
      simulateBlocks,
      request,
    } = tracingClient(ALCHEMY_REFUSAL, [[{ gasUsed: '0x1', output: '0x' }]])

    await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })
    await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(simulateBlocks.callCount).to.equal(1)
    expect(request.callCount).to.equal(2)
  })

  const transientFailures: [string, Error][] = [
    ['a 503', new HttpRequestError({ url: 'https://rpc.example', status: 503, body: SIMULATE_BODY })],
    [
      'a 429 rate limit',
      new HttpRequestError({
        url: 'https://rpc.example',
        status: 429,
        body: SIMULATE_BODY,
        details: 'Too Many Requests',
      }),
    ],
    ['a timeout', new TimeoutError({ url: 'https://rpc.example', body: SIMULATE_BODY })],
    [
      'a -32000 node error',
      new RpcRequestError({
        url: 'https://rpc.example',
        body: SIMULATE_BODY,
        error: { code: -32000, message: 'header not found' },
      }),
    ],
  ]
  for (const [name, failure] of transientFailures) {
    it(`throws ${name} without tracing or giving up on eth_simulateV1, though viem names the method in its message`, async () => {
      expect(failure.message).to.include('eth_simulateV1')
      const { client: flaky, simulateBlocks, request } = tracingClient(failure, [])

      for (let attempt = 0; attempt < 2; attempt++) {
        let thrown: Error | undefined
        try {
          await simulateCalls(flaky, { account, calls: [{ to, data: '0x1234' }] })
        } catch (error) {
          thrown = error as Error
        }
        expect(thrown?.message).to.match(/^eth_simulateV1 failed: /)
        expect((thrown?.cause as Error).name).to.equal(failure.name)
      }

      expect(simulateBlocks.callCount).to.equal(2)
      expect(request.called).to.equal(false)
    })
  }

  it('reports a reverted call as a failure whose error carries the raw revert, like eth_simulateV1 does', async () => {
    const revert = '0x08c379a0'
    const { client: pharos } = tracingClient(ALCHEMY_REFUSAL, [
      [{ gasUsed: '0x2', output: revert, error: 'execution reverted', logs: [log(to, '0x01', 0)] }],
    ])

    const { results } = await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(results[0]!.status).to.equal('failure')
    expect(results[0]!.data).to.equal(revert)
    expect(results[0]!.logs).to.equal(undefined)
    const reverted = (results[0]!.error as BaseError).walk((error) => error instanceof ContractFunctionRevertedError)
    expect(reverted).to.be.instanceOf(ContractFunctionRevertedError)
  })

  it('keeps the logs of nested calls in emission order and drops those of a reverted subcall', async () => {
    const { client: pharos } = tracingClient(ALCHEMY_REFUSAL, [
      [
        {
          gasUsed: '0x3',
          output: '0x',
          logs: [log(to, '0x01', 0), log(to, '0x04', 2)],
          calls: [
            { logs: [log(account, '0x02', 0)], calls: [{ logs: [log(account, '0x03', 0)] }] },
            { error: 'execution reverted', logs: [log(account, '0xff', 0)] },
          ],
        },
      ],
    ])

    const { results } = await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(results[0]!.logs!.map((entry) => entry.data)).to.deep.equal(['0x01', '0x02', '0x03', '0x04'])
  })

  it('encodes a call given by ABI and decodes its result', async () => {
    const abi = parseAbi(['function balanceOf(address) view returns (uint256)'])
    const { client: pharos, request } = tracingClient(ALCHEMY_REFUSAL, [
      [{ gasUsed: '0x1', output: `0x${'0'.repeat(62)}2a` }],
    ])

    const { results } = await simulateCalls(pharos, {
      account,
      calls: [{ to, abi, functionName: 'balanceOf', args: [account] }],
    })

    expect(request.firstCall.args[0].params[0][0].transactions[0].data).to.equal(
      encodeFunctionData({ abi, functionName: 'balanceOf', args: [account] })
    )
    expect(results[0]!.result).to.equal(42n)
  })

  it('names both methods when the RPC has neither', async () => {
    const simulateBlocks = sinon.stub().rejects(METHOD_NOT_FOUND)
    const request = sinon.stub().rejects(METHOD_NOT_FOUND)
    const bare = {
      getBlock: async () => ({ gasLimit: 3_000_000n }),
      simulateBlocks,
      request,
    } as unknown as PublicClient

    let thrown: Error | undefined
    try {
      await simulateCalls(bare, { account, calls: [{ to, data: '0x1234' }] })
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown?.message).to.match(/none of eth_simulateV1, debug_traceCallMany and debug_traceCall/)
    expect(thrown?.message).to.not.contain('https://')
  })
})

describe("simulateCalls on an RPC without eth_simulateV1 or debug_traceCallMany (Alchemy's Pharos)", () => {
  function pharosClient(traced: unknown) {
    const simulateBlocks = sinon.stub().rejects(ALCHEMY_REFUSAL)
    const request = sinon.stub()
    request.withArgs(sinon.match({ method: 'debug_traceCallMany' })).rejects(METHOD_NOT_FOUND)
    request.withArgs(sinon.match({ method: 'debug_traceCall' })).resolves(traced)
    return {
      client: { getBlock: async () => ({ gasLimit: 3_000_000n }), simulateBlocks, request } as unknown as PublicClient,
      request,
    }
  }

  it('traces a single call with debug_traceCall and keeps its logs, so message batches are still sized', async () => {
    const { client: pharos, request } = pharosClient({
      gasUsed: '0x5208',
      output: '0x',
      logs: [log(to, '0x01', 0)],
    })

    const { results } = await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(request.args.map(([body]) => body.method)).to.deep.equal(['debug_traceCallMany', 'debug_traceCall'])
    const [transaction, block, config] = request.lastCall.args[0].params
    expect(transaction).to.deep.equal({ from: account, to, data: '0x1234' })
    expect(block).to.equal('latest')
    expect(config).to.deep.include({ tracer: 'callTracer', tracerConfig: { withLog: true } })
    expect(results[0]!.status).to.equal('success')
    expect(results[0]!.gasUsed).to.equal(21000n)
    expect(results[0]!.logs).to.have.length(1)
  })

  it('refuses a call after earlier ones instead of tracing it without their state', async () => {
    const { client: pharos, request } = pharosClient({ gasUsed: '0x5208', output: '0x' })

    let thrown: Error | undefined
    try {
      await simulateCalls(pharos, {
        account,
        calls: [
          { to, data: '0x1234' },
          { to, data: '0x5678' },
        ],
      })
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown?.message).to.match(/cannot carry the 1 earlier call\(s\)/)
    expect(request.args.map(([body]) => body.method)).to.not.include('debug_traceCall')
  })

  it('stops asking for debug_traceCallMany on a client that has refused it once', async () => {
    const { client: pharos, request } = pharosClient({ gasUsed: '0x5208', output: '0x' })

    await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })
    await simulateCalls(pharos, { account, calls: [{ to, data: '0x1234' }] })

    expect(request.args.map(([body]) => body.method)).to.deep.equal([
      'debug_traceCallMany',
      'debug_traceCall',
      'debug_traceCall',
    ])
  })
})

describe('simulateCalls errors', () => {
  const KEYED_URL = 'https://pharos-mainnet.example/v2/secretkey'

  it('keeps the RPC URL out of the message and the cause of a failed eth_simulateV1, which every caller passes on', async () => {
    const failure = new HttpRequestError({ url: KEYED_URL, status: 429, body: SIMULATE_BODY })
    const { client: flaky } = tracingClient(failure, [])

    let thrown: Error | undefined
    try {
      await simulateCalls(flaky, { account, calls: [{ to, data: '0x1234' }] })
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown?.message).to.not.contain('secretkey')
    expect((thrown?.cause as Error).message).to.not.contain('secretkey')
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).to.not.contain('secretkey')
  })

  it('keeps the RPC URL out of the cause when no tracing method is served either', async () => {
    const refusal = new RpcRequestError({
      body: SIMULATE_BODY,
      url: KEYED_URL,
      error: { code: -32601, message: 'method error; invalid method' },
    })
    const bare = {
      getBlock: async () => ({ gasLimit: 3_000_000n }),
      simulateBlocks: sinon.stub().rejects(refusal),
      request: sinon.stub().rejects(refusal),
    } as unknown as PublicClient

    let thrown: Error | undefined
    try {
      await simulateCalls(bare, { account, calls: [{ to, data: '0x1234' }] })
    } catch (error) {
      thrown = error as Error
    }

    expect(thrown?.message).to.not.contain('secretkey')
    expect((thrown?.cause as Error).message).to.not.contain('secretkey')
  })
})

describe('withoutRpcUrls', () => {
  it('drops an RPC URL, key included, from an error message', () => {
    expect(
      withoutRpcUrls('Method not found. URL: https://pharos-mainnet.g.alchemy.com/v2/secretkey Request body: {}')
    ).to.equal('Method not found. URL: <rpc url> Request body: {}')
  })
})
