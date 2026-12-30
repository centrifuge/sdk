import { ABIS_V3_3 } from '@centrifuge/protocol'
import { expect } from 'chai'
import { getAbiItem, toFunctionSelector, type Abi } from 'viem'
import { formatAbiItem } from 'viem/utils'
import { PROTOCOL_GUARDIAN_SAFE_ABI } from './protocolGuardian.js'

describe('PROTOCOL_GUARDIAN_SAFE_ABI', () => {
  it('pins safe() to the signature and selector IProtocolGuardian declares', () => {
    const item = getAbiItem({ abi: PROTOCOL_GUARDIAN_SAFE_ABI, name: 'safe' })
    expect(formatAbiItem(item)).to.equal('safe()')
    expect(item.outputs.map((output) => output.type)).to.deep.equal(['address'])
    expect(toFunctionSelector(item)).to.equal('0x186f0354')
  })

  it('matches the book\'s ProtocolGuardian, when the set carries one', () => {
    const book = (ABIS_V3_3 as Record<string, Abi | undefined>).ProtocolGuardian
    if (!book) return
    const item = getAbiItem({ abi: book, name: 'safe' })
    expect(item && formatAbiItem(item)).to.equal('safe()')
  })
})
