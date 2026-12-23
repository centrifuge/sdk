import { expect } from 'chai'
import { encodePacked } from 'viem'
import type { HexString } from '../types/index.js'
import { decodeRestrictionPayload, describeRestriction, MEMBERSHIP_NEVER_EXPIRES } from './crosschainFormat.js'
import { describeHubCall } from './hubCallDescription.js'

const WHO = '0x42b7c0ffee1234567890abcdef1234567890beef' as HexString
const WHO32 = `${WHO}000000000000000000000000` as HexString
const SHORT = '0x42b...eef'
const context = { networks: { 1: 'ethereum', 8453: 'base' } }

const restriction = (type: number, validUntil?: bigint) =>
  validUntil === undefined
    ? encodePacked(['uint8', 'bytes32'], [type, WHO32])
    : encodePacked(['uint8', 'bytes32', 'uint64'], [type, WHO32, validUntil])

describe('describeHubCall', () => {
  it('names an added or removed spoke manager with its network, and says which grants access', () => {
    const call = (canManage: boolean) => ({ poolId: 1n, centrifugeId: 8453, kind: 2, who: WHO32, canManage })
    expect(describeHubCall('updateManager', call(true), context)).to.deep.equal({
      line: `Add ${SHORT} as spoke manager on Base`,
      grants: true,
    })
    expect(describeHubCall('updateManager', call(false), context)).to.deep.equal({
      line: `Remove ${SHORT} as spoke manager on Base`,
      grants: false,
    })
  })

  it('names a manager kind it does not know by its byte, and a missing flag as unknown', () => {
    expect(
      describeHubCall('updateManager', { centrifugeId: 1, kind: 9, who: WHO32, canManage: true }, context)?.line
    ).to.equal(`Add ${SHORT} as manager (kind 9) on Ethereum`)
    expect(describeHubCall('updateHubManager', { who: WHO }, context)).to.deep.equal({
      line: `Add or Remove (unknown) ${SHORT} as hub manager`,
      grants: null,
    })
  })

  it('reads a hub manager change', () => {
    expect(describeHubCall('updateHubManager', { poolId: 1n, who: WHO, canManage: true })).to.deep.equal({
      line: `Add ${SHORT} as hub manager`,
      grants: true,
    })
  })

  it('tells an added investor from a removed one and a freeze from an unfreeze, from the restriction payload', () => {
    const call = (payload: HexString) => ({ poolId: 1n, centrifugeId: 1, payload })
    expect(describeHubCall('updateRestriction', call(restriction(1, 4294967295n)), context)).to.deep.equal({
      line: `Add ${SHORT} as investor on Ethereum`,
      grants: true,
    })
    // The app removes an investor by ending the membership a minute after it schedules the call.
    expect(
      describeHubCall('updateRestriction', call(restriction(1, 1797000060n)), { ...context, at: 1797000000 })
    ).to.deep.equal({ line: `Remove ${SHORT} as investor on Ethereum`, grants: false })
    expect(
      describeHubCall('updateRestriction', call(restriction(1, 1798761600n)), { ...context, at: 1797000000 })
    ).to.deep.equal({ line: `Add ${SHORT} as investor until 2027-01-01 on Ethereum`, grants: true })
    // Without the call's time an end a minute ahead cannot be told from a later one, so neither side is claimed.
    expect(describeHubCall('updateRestriction', call(restriction(1, 1797000060n)), context)).to.deep.equal({
      line: `Set membership of ${SHORT} to end 2026-12-11 on Ethereum`,
      grants: null,
    })
    // A fractional time or one in milliseconds still reads; a membership that never ends stays an addition.
    expect(
      describeHubCall('updateRestriction', call(restriction(1, 1797000060n)), { ...context, at: 1797000000.123 })?.line
    ).to.equal(`Remove ${SHORT} as investor on Ethereum`)
    expect(
      describeHubCall('updateRestriction', call(restriction(1, 4294967295n)), { ...context, at: 1797000000123 })?.grants
    ).to.equal(true)
    expect(
      describeHubCall('updateRestriction', call(restriction(1, 1797000060n)), { ...context, at: 1797000000123 })?.grants
    ).to.equal(false)
    // A member payload whose end is not hex reads without the end instead of throwing.
    expect(
      describeHubCall(
        'updateRestriction',
        call(`${restriction(2)}${'zz'.repeat(8)}`.replace('0x02', '0x01') as HexString),
        context
      )
    ).to.deep.equal({ line: `Update investor membership of ${SHORT} on Ethereum`, grants: null })
    expect(describeHubCall('updateRestriction', call(restriction(2)), context)).to.deep.equal({
      line: `Freeze investor ${SHORT} on Ethereum`,
      grants: false,
    })
    expect(describeHubCall('updateRestriction', call(restriction(3)), context)).to.deep.equal({
      line: `Unfreeze investor ${SHORT} on Ethereum`,
      grants: true,
    })
    expect(describeHubCall('updateRestriction', call(restriction(9)), context)).to.deep.equal({
      line: 'Update restriction (unknown type) on Ethereum',
      grants: null,
    })
  })

  it('reads a restriction payload into fields that a caller showing them words as describeHubCall does', () => {
    const removal = decodeRestrictionPayload(restriction(1, 1797000060n))
    expect(removal).to.deep.equal({ type: 'member', user: WHO32, validUntil: 1797000060n })
    expect(describeRestriction(removal, 1797000000, 'on Ethereum')).to.deep.equal(
      describeHubCall(
        'updateRestriction',
        { centrifugeId: 1, payload: restriction(1, 1797000060n) },
        { ...context, at: 1797000000 }
      )
    )
    expect(decodeRestrictionPayload(restriction(1, MEMBERSHIP_NEVER_EXPIRES))).to.deep.include({
      validUntil: MEMBERSHIP_NEVER_EXPIRES,
    })
    expect(decodeRestrictionPayload(restriction(2))).to.deep.equal({ type: 'freeze', user: WHO32 })
    expect(decodeRestrictionPayload('0x01')).to.deep.equal({ type: 'unknown' })
  })

  it('says how many adapters a network gets and how many must confirm', () => {
    const call = { poolId: 1n, centrifugeId: 8453, localAdapters: [WHO, WHO], remoteAdapters: [], threshold: 1 }
    expect(describeHubCall('setAdapters', call, context)).to.deep.equal({
      line: 'Set 2 adapters on Base, 1 of 2 must confirm',
      grants: null,
    })
  })

  it('names both request managers it sets, the hub one being the contract the Hub trusts, and reads a clear', () => {
    const HUB = '0x1111111111111111111111111111111111111aaa'
    expect(
      describeHubCall('setRequestManager', { centrifugeId: 1, hubManager: HUB, spokeManager: WHO32 }, context)
    ).to.deep.equal({
      line: `Set request manager on Ethereum to 0x111...aaa on the hub and ${SHORT} on the spoke`,
      grants: true,
    })
    expect(
      describeHubCall(
        'setRequestManager',
        { centrifugeId: 1, hubManager: `0x${'0'.repeat(40)}`, spokeManager: `0x${'0'.repeat(64)}` },
        context
      )
    ).to.deep.equal({ line: 'Clear request manager on Ethereum', grants: false })
  })

  it('leaves a function it does not describe, and a call with no arguments, to the catalogue name', () => {
    expect(describeHubCall('updateSharePrice', { poolId: 1n }, context)).to.equal(undefined)
    expect(describeHubCall('updateManager', null, context)).to.equal(undefined)
  })
})
