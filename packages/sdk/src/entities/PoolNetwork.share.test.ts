import { expect } from 'chai'
import { firstValueFrom, of } from 'rxjs'
import { ContractFunctionRevertedError } from 'viem'
import { ABIS_V3_2 } from '@centrifuge/protocol'
import { NULL_ADDRESS } from '../constants.js'
import { PoolId, ShareClassId } from '../utils/types.js'
import { Pool } from './Pool.js'
import { PoolNetwork } from './PoolNetwork.js'

const poolId = PoolId.from(1, 1)
const scId = ShareClassId.from(poolId, 1)
const SHARE_TOKEN = '0x1111111111111111111111111111111111111111'

function network(readContract: () => Promise<unknown>) {
  const root = {
    config: { disableRepeatOnEvents: true },
    _transact: () => undefined,
    _query: (_keys: unknown, callback: () => unknown) => callback(),
    protocolContext: () => of({ protocolVersion: '3.2', spoke: SHARE_TOKEN, contractAbis: ABIS_V3_2 }),
    getClient: () => of({ readContract }),
  }
  return new PoolNetwork(root as any, new Pool(root as any, poolId.raw), 2)
}

function revert() {
  return new ContractFunctionRevertedError({ abi: ABIS_V3_2.Spoke as any, functionName: 'shareToken' })
}

describe('PoolNetwork._share', () => {
  it('returns the share token the Spoke answers with', async () => {
    const token = await firstValueFrom(network(async () => SHARE_TOKEN)._share(scId, false))
    expect(token).to.equal(SHARE_TOKEN)
  })

  it('reads a revert as "not deployed" when asked not to throw', async () => {
    const token = await firstValueFrom(
      network(async () => {
        throw revert()
      })._share(scId, false)
    )
    expect(token).to.equal(NULL_ADDRESS)
  })

  it('does not read a failed RPC call as "not deployed"', async () => {
    let error: Error | undefined
    try {
      await firstValueFrom(
        network(async () => {
          throw new Error('HTTP request failed: 429')
        })._share(scId, false)
      )
    } catch (e) {
      error = e as Error
    }
    expect(error?.message).to.contain('429')
  })
})
