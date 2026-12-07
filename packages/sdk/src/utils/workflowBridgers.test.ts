import { expect } from 'chai'
import type { MarketplaceWorkflow } from '../types/workflow.js'
import { PoolId } from './types.js'
import { workflowBridgerPools } from './workflowBridgers.js'

const RUNNING_POOL = PoolId.from(1, 1)

function workflow(inputs: string[], variables: Record<string, string> = {}): MarketplaceWorkflow {
  return {
    workflowRef: 'cfg_ethereum_jaaa_transfer_to_base',
    variables,
    actions: [
      {
        target: '$balanceSheet',
        selector: 'function withdraw(uint64,bytes16,address,uint256,address,uint128)',
        inputs: [],
      },
      ...inputs.map((input) => ({
        target: '$spoke',
        selector: 'function crosschainTransferShares(uint16,uint64,bytes16,bytes32,uint128,uint128)',
        inputs: [
          { parameter: 'uint16', input: ['$destinationCentrifugeId'] },
          { parameter: 'uint64', input: [input] },
        ],
      })),
    ],
  } as unknown as MarketplaceWorkflow
}

describe('utils/workflowBridgers', () => {
  it('names the pool of the held share class a v3.3 transfer pins', () => {
    const pools = workflowBridgerPools(workflow(['$sharePoolId'], { sharePoolId: '281474976710663' }), RUNNING_POOL)
    expect(pools.map(String)).to.deep.equal(['281474976710663'])
  })

  it('names the running pool for a transfer of its own shares', () => {
    expect(workflowBridgerPools(workflow(['$poolId']), RUNNING_POOL).map(String)).to.deep.equal([
      RUNNING_POOL.toString(),
    ])
  })

  it('names each pool once, and none for a workflow without a transfer', () => {
    expect(workflowBridgerPools(workflow(['42', '42']), RUNNING_POOL).map(String)).to.deep.equal(['42'])
    expect(workflowBridgerPools(workflow([]), RUNNING_POOL)).to.deep.equal([])
  })

  it('leaves out a transfer the policy entry excludes', () => {
    expect(workflowBridgerPools(workflow(['42', '43']), RUNNING_POOL, [2]).map(String)).to.deep.equal(['42'])
  })

  it('refuses a pool id input that does not resolve to a pool id', () => {
    expect(() => workflowBridgerPools(workflow(['$sharePoolId']), RUNNING_POOL)).to.throw(
      /does not resolve to a pool id/
    )
  })
})
