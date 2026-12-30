import { expect } from 'chai'
import sinon from 'sinon'
import { Centrifuge } from '../Centrifuge.js'
import { PoolId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { toPoolVetoes } from './poolVetoes.js'

const poolId = PoolId.from(1, 1)

const SUPERVISOR = '0x1111111111111111111111111111111111111111'
const STRAY = '0x2222222222222222222222222222222222222222'
const SENTINEL = '0x3333333333333333333333333333333333333333'
const SAFE = '0x4444444444444444444444444444444444444444'
const RETIRED = '0x5555555555555555555555555555555555555555'
const RELAYER = '0x6666666666666666666666666666666666666666'

function sender(row: Record<string, unknown>) {
  return {
    centrifugeId: '1',
    eventKind: 'HUB_REGISTRY_AUTHORIZATION_CANCELED',
    caller: SUPERVISOR,
    authId: '0xa1',
    txSender: SENTINEL,
    txTo: SUPERVISOR,
    createdAt: '2026-12-01T10:00:00.000000+00:00',
    createdAtTxHash: '0xt1',
    createdAtLogIndex: 3,
    ...row,
  }
}

function sentinelRole(address: string, isEnabled = true, sourceAddress = SUPERVISOR) {
  return {
    centrifugeId: '1',
    role: 'SENTINEL',
    sourceAddress,
    tokenId: '',
    address,
    holderCentrifugeId: '',
    isEnabled,
    updatedAt: '2026-12-01T09:00:00.000000+00:00',
  }
}

describe('Pool.vetoes', () => {
  let centrifuge: Centrifuge
  let pool: Pool
  let executeGraphql: sinon.SinonStub

  const answer = (senders: unknown[], roles: unknown[]) => {
    executeGraphql.callsFake(async (document: string) => {
      if (document.includes('poolRoles(')) {
        return { poolRoles: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: roles } }
      }
      if (document.includes('txSender')) {
        return { poolAuthorizationEvents: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: senders } }
      }
      if (document.includes('poolManagers(')) {
        return { poolManagers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
      }
      return { tokens: { nodes: [] } }
    })
  }

  beforeEach(() => {
    centrifuge = new Centrifuge({ environment: 'testnet' })
    executeGraphql = sinon.stub(centrifuge as any, '_executeGraphql')
    pool = new Pool(centrifuge, poolId)
    // The holders' contract names read the chain; a veto needs none of them.
    sinon.stub(pool, '_roleChainContracts').resolves(new Map())
  })

  afterEach(() => sinon.restore())

  it('names the sentinel that signed the cancel through its Supervisor', async () => {
    answer([sender({})], [sentinelRole(SENTINEL)])

    expect(await pool.vetoes()).to.deep.equal([
      {
        centrifugeId: 1,
        authId: '0xa1',
        supervisor: SUPERVISOR,
        sentinel: SENTINEL,
        vetoedAt: '2026-12-01T10:00:00.000000+00:00',
        txHash: '0xt1',
      },
    ])
  })

  it('names a sentinel Safe by the transaction recipient when an owner executed it', async () => {
    answer([sender({ txSender: '0x7777777777777777777777777777777777777777', txTo: SAFE.toUpperCase().replace('0X', '0x') })], [
      sentinelRole(SAFE),
    ])

    expect((await pool.vetoes())[0]!.sentinel).to.equal(SAFE)
  })

  it('names the Safe, not its executing owner, when the owner is a sentinel too, since the Supervisor sees the Safe', async () => {
    answer([sender({ txSender: SENTINEL, txTo: SAFE })], [sentinelRole(SENTINEL), sentinelRole(SAFE)])

    expect((await pool.vetoes())[0]!.sentinel).to.equal(SAFE)
  })

  it('keeps the sentinel of a veto after that sentinel is revoked', async () => {
    answer([sender({ txSender: RETIRED })], [sentinelRole(SENTINEL), sentinelRole(RETIRED, false)])

    expect((await pool.vetoes())[0]!.sentinel).to.equal(RETIRED)
  })

  it('leaves the sentinel unknown when neither address was a sentinel, or the sender was not stored', async () => {
    answer(
      [
        sender({ txSender: RELAYER, txTo: RELAYER }),
        sender({ txSender: null, txTo: null, createdAtTxHash: '0xt3' }),
      ],
      [sentinelRole(SENTINEL)]
    )

    expect((await pool.vetoes()).map((veto) => veto.sentinel)).to.deep.equal([null, null])
  })

  it('refuses a malformed sender row with the entry named, as the backend hands the body over unchecked', async () => {
    expect(() => toPoolVetoes([sender({ caller: 42 }) as any], [])).to.throw('poolAuthorizationSenders')
  })

  it('leaves out a cancel by anyone but a Supervisor of the pool, and every other kind of log', async () => {
    answer(
      [
        sender({ caller: STRAY }),
        sender({ caller: '0x8888888888888888888888888888888888888888' }),
        sender({ eventKind: 'HUB_REGISTRY_AUTHORIZATION_SCHEDULED' }),
        sender({ centrifugeId: '2' }),
      ],
      [sentinelRole(SENTINEL)]
    )

    expect(await pool.vetoes()).to.deep.equal([])
  })

  it('reads the senders apart from the authorization log, so an older indexer only fails this read', async () => {
    answer([], [])

    await pool.vetoes()

    const documents = executeGraphql.getCalls().map((call) => call.args[0] as string)
    expect(documents.some((document) => document.includes('txSender'))).to.equal(true)
    expect(documents.filter((document) => document.includes('txSender')).every((d) => !d.includes('calldata'))).to.equal(
      true
    )
  })
})
