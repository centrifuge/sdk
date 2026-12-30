import { ABIS_V3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { encodeFunctionData, getAbiItem, type Abi } from 'viem'
import { formatAbiItem } from 'viem/utils'
import { managerCallTargetKindOf, SUPERVISOR_ABI } from './managerCallTargets.js'

function functionOf(abi: Abi, name: string) {
  const item = getAbiItem({ abi, name })
  if (!item || item.type !== 'function') throw new Error(`${name} is not a function of the ABI`)
  return item
}

// The address book carries no Supervisor ABI, so the fragment is pinned to `src/managers/hub/Supervisor.sol` of
// centrifuge/protocol: `IHub public immutable hub`, `PoolId public immutable poolId`, `uint256 public sentinelCount`.
describe('SUPERVISOR_ABI', () => {
  for (const [name, output] of [
    ['hub', 'address'],
    ['poolId', 'uint64'],
    ['sentinelCount', 'uint256'],
  ] as const) {
    it(`declares ${name}() as a parameterless view returning ${output}, as the public getter compiles`, () => {
      const item = functionOf(SUPERVISOR_ABI, name)
      expect(formatAbiItem(item)).to.equal(`${name}()`)
      expect(item.stateMutability).to.equal('view')
      expect(item.outputs.map((o) => o.type)).to.deep.equal([output])
    })
  }

  it('encodes with the selectors foundry computes for the protocol getters', () => {
    // `cast sig 'hub()'`, `cast sig 'poolId()'`, `cast sig 'sentinelCount()'`
    expect(encodeFunctionData({ abi: SUPERVISOR_ABI, functionName: 'hub' })).to.equal('0x365a86fc')
    expect(encodeFunctionData({ abi: SUPERVISOR_ABI, functionName: 'poolId' })).to.equal('0x3e0dc34e')
    expect(encodeFunctionData({ abi: SUPERVISOR_ABI, functionName: 'sentinelCount' })).to.equal('0x330f251d')
  })
})

describe('OnchainPMFactory.getAddress, the read that places a pool OnchainPM', () => {
  it('is a view of the pool ID returning the address, in the v3.3 address book', () => {
    const item = functionOf(ABIS_V3_3.OnchainPMFactory, 'getAddress')
    expect(formatAbiItem(item)).to.equal('getAddress(uint64)')
    expect(item.stateMutability).to.equal('view')
    expect(item.outputs.map((o) => o.type)).to.deep.equal(['address'])
  })
})

describe('managerCallTargetKindOf', () => {
  it('names a singleton by its registry key, every transfer hook as one kind', () => {
    expect(managerCallTargetKindOf('batchRequestManager')).to.equal('batchRequestManager')
    expect(managerCallTargetKindOf('navManager')).to.equal('navManager')
    expect(managerCallTargetKindOf('freezeOnlyHook')).to.equal('transferHook')
    expect(managerCallTargetKindOf('redemptionRestrictionsHook')).to.equal('transferHook')
  })

  it('answers null for a contract that takes no manager call, and for a key the map only inherits', () => {
    expect(managerCallTargetKindOf('hub')).to.equal(null)
    expect(managerCallTargetKindOf('onOffRampFactory')).to.equal(null)
    expect(managerCallTargetKindOf('constructor')).to.equal(null)
  })
})
