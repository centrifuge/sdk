import { expect } from 'chai'
import { orderPoolManagerUpdates } from './poolManagerUpdates.js'

const S = '0x1111111111111111111111111111111111111111' as const
const A = '0x2222222222222222222222222222222222222222' as const
const B = '0x3333333333333333333333333333333333333333' as const

describe('orderPoolManagerUpdates', () => {
  it('refuses the signer listed twice, which would otherwise pass the check and then revoke the last manager', () => {
    expect(() =>
      orderPoolManagerUpdates(
        [S],
        [
          { address: S, canManage: false },
          { address: S, canManage: true },
        ],
        S
      )
    ).to.throw('Duplicate pool manager update')
  })

  it('refuses a repeated address in a different case', () => {
    expect(() =>
      orderPoolManagerUpdates(
        [S],
        [
          { address: A, canManage: true },
          { address: A.toUpperCase().replace('0X', '0x') as `0x${string}`, canManage: false },
        ],
        S
      )
    ).to.throw('Duplicate pool manager update')
  })

  it('refuses removing every manager', () => {
    expect(() => orderPoolManagerUpdates([S], [{ address: S, canManage: false }], S)).to.throw(
      'Cannot remove all pool managers'
    )
  })

  it('moves the signer update last and leaves the caller array untouched', () => {
    const updates: { address: `0x${string}`; canManage: boolean }[] = [
      { address: S, canManage: false },
      { address: A, canManage: true },
      { address: B, canManage: true },
    ]
    const copy = structuredClone(updates)

    const ordered = orderPoolManagerUpdates([S], updates, S)

    expect(ordered.map((u) => u.address)).to.deep.equal([A, B, S])
    expect(updates).to.deep.equal(copy)
  })

  it('keeps caller order when the signer is not in the batch', () => {
    const ordered = orderPoolManagerUpdates(
      [S],
      [
        { address: B, canManage: true },
        { address: A, canManage: true },
      ],
      S
    )
    expect(ordered.map((u) => u.address)).to.deep.equal([B, A])
  })
})
