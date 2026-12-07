import { ABIS_V3_3, MANAGER_KIND, UnsupportedForProtocolVersionError } from '@centrifuge/protocol'
import { expect } from 'chai'
import sinon from 'sinon'
import { decodeFunctionData, getAddress } from 'viem'
import { HUB, pool32Id, pool33Id, setupV33, signer, SPOKE, who } from '../tests/hubGroup.js'
import { MessageTypeV3_3, messageV3_3 } from '../types/transaction.js'
import { addressToBytes32 } from '../utils/index.js'
import { Pool } from './Pool.js'

describe('Pool.updateBridgers', () => {
  afterEach(() => sinon.restore())

  function decodeCalls(data: `0x${string}`) {
    const outer = decodeFunctionData({ abi: ABIS_V3_3.Hub, data })
    const inner = outer.functionName === 'multicall' ? (outer.args[0] as `0x${string}`[]) : [data]
    return inner.map((call) => decodeFunctionData({ abi: ABIS_V3_3.Hub, data: call }))
  }

  it('sends one Hub.updateManager of kind bridger per chain, with an UpdateManager message to each', async () => {
    const { centrifuge, build } = setupV33()
    const pool = new Pool(centrifuge, pool33Id)

    const built = await build(
      pool.updateBridgers([
        { centrifugeId: SPOKE, address: who, canBridge: true },
        { centrifugeId: HUB, address: who, canBridge: false },
      ])
    )

    const hub = (await centrifuge.protocolContext(pool33Id)).hub
    expect(built.to.toLowerCase()).to.equal(hub.toLowerCase())
    const calls = decodeCalls(built.data)
    expect(calls.map(({ functionName }) => functionName)).to.deep.equal(['updateManager', 'updateManager'])
    expect(calls.map(({ args }) => args)).to.deep.equal([
      [pool33Id.raw, SPOKE, MANAGER_KIND.bridger, addressToBytes32(who), true, getAddress(signer)],
      [pool33Id.raw, HUB, MANAGER_KIND.bridger, addressToBytes32(who), false, getAddress(signer)],
    ])
    expect(built.messages).to.deep.equal({
      [SPOKE]: [messageV3_3(MessageTypeV3_3.UpdateManager, pool33Id)],
      [HUB]: [messageV3_3(MessageTypeV3_3.UpdateManager, pool33Id)],
    })
  })

  it('refuses an empty list, which leaves no network to update', async () => {
    const { centrifuge, build } = setupV33()
    const pool = new Pool(centrifuge, pool33Id)

    let error: unknown
    try {
      await build(pool.updateBridgers([]))
    } catch (e) {
      error = e
    }

    expect(error).to.be.instanceOf(Error)
    expect((error as Error).message).to.equal('No enabled networks to update bridgers')
  })

  it('refuses a v3.2 pool, whose spoke has no bridger role', async () => {
    const { centrifuge, build } = setupV33()
    const pool = new Pool(centrifuge, pool32Id)

    let error: unknown
    try {
      await build(pool.updateBridgers([{ centrifugeId: SPOKE, address: who, canBridge: true }]))
    } catch (e) {
      error = e
    }

    expect(error).to.be.instanceOf(UnsupportedForProtocolVersionError)
  })
})
