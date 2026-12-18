import { expect } from 'chai'
import { encodeAbiParameters } from 'viem'
import {
  CROSSCHAIN_MESSAGE_DESCRIPTION_COMPLETE,
  crosschainMessageFields,
  describeCrosschainMessage,
  isCrosschainMessageDescriptionComplete,
  type CrosschainMessageDescriptionContext,
} from './crosschainMessageDescription.js'

// Addresses arrive left-aligned in a 32-byte word (address high bytes, zero-padded tail),
// so `relevantBytes: 20` keeps the leading address and drops the padding.
const ADDRESS = '0xac4e6f1234567890abcdef1234567890abcd0032000000000000000000000000'
const SHORT = '0xac4...032'
const ASSET_ID = '31153781151208965771182977975320577'

// Amounts render in the runtime's locale, so a `cs_CZ` machine prints `1,234568`.
const parts = new Intl.NumberFormat(undefined, { useGrouping: true }).formatToParts(1234567.1)
const DECIMAL = parts.find((part) => part.type === 'decimal')?.value ?? '.'
const GROUP = parts.find((part) => part.type === 'group')?.value ?? ','

const describe_ = (messageType: string, data: unknown, context?: CrosschainMessageDescriptionContext) =>
  describeCrosschainMessage({ messageType, data }, context)

describe('describeCrosschainMessage', () => {
  it('reads the JSON string the indexer sends as data', () => {
    expect(describe_('SetRequestManager', JSON.stringify({ manager: ADDRESS }))).to.equal(
      `Set ${SHORT} as request manager`
    )
    expect(describe_('SetRequestManager', 'not json')).to.equal('Set request manager')
  })

  it('ScheduleUpgrade and CancelUpgrade name the target, and drop it when missing', () => {
    expect(describe_('ScheduleUpgrade', { target: ADDRESS })).to.equal(`Schedule upgrade ${SHORT}`)
    expect(describe_('CancelUpgrade', { target: ADDRESS })).to.equal(`Cancel upgrade ${SHORT}`)
    expect(describe_('ScheduleUpgrade', {})).to.equal('Schedule upgrade')
  })

  it('RegisterAsset names the asset ID and an ERC-6909 token ID', () => {
    expect(describe_('RegisterAsset', { assetId: ASSET_ID })).to.equal('Register asset ID 311...577')
    expect(describe_('RegisterAsset', { assetId: ASSET_ID, tokenId: '7' })).to.equal(
      'Register asset ID 311...577 (token ID 7)'
    )
    expect(describe_('RegisterAsset', { tokenId: '0' })).to.equal('Register asset')
  })

  it('SetPoolAdapters counts the adapters in the encoded list and says how many must confirm', () => {
    const adapterList = `0x0002${'11'.repeat(32)}${'22'.repeat(32)}`
    expect(describe_('SetPoolAdapters', { adapterList, threshold: 2 })).to.equal(
      'Set 2 pool adapters, 2 of 2 must confirm'
    )
    expect(describe_('SetPoolAdapters', { adapterList: `0x0001${'11'.repeat(32)}`, threshold: '1' })).to.equal(
      'Set 1 pool adapter, 1 of 1 must confirm'
    )
    // A list whose length does not match its count is not counted.
    expect(describe_('SetPoolAdapters', { adapterList: '0x0003', threshold: 1 })).to.equal(
      'Set pool adapters, 1 of ? must confirm'
    )
  })

  it('NotifyPool and NotifyShareClass read the token, else the pool first token, else drop it', () => {
    const token = { name: 'Anemoy', symbol: 'ANEMOY' }
    expect(describe_('NotifyPool', {}, { token })).to.equal('Deploy pool Anemoy')
    expect(describe_('NotifyShareClass', {}, { token })).to.equal('Deploy share token ANEMOY')
    const pool = { tokens: [{ name: 'Janus', symbol: 'JTRSY' }] }
    expect(describe_('NotifyPool', {}, { pool })).to.equal('Deploy pool Janus')
    expect(describe_('NotifyShareClass', {}, { pool })).to.equal('Deploy share token JTRSY')
    expect(describe_('NotifyPool', {})).to.equal('Deploy pool')
  })

  it('NotifyPricePoolPerShare scales an 18-decimal price to 6 places in the runtime locale', () => {
    const data = { price: 1234567890000000000n.toString() }
    expect(describe_('NotifyPricePoolPerShare', data, { token: { symbol: 'USDC' } })).to.equal(
      `Update USDC price to 1${DECIMAL}234568`
    )
    expect(describe_('NotifyPricePoolPerShare', {})).to.equal('Update share price')
  })

  it('NotifyPricePoolPerAsset names the asset when the context knows it', () => {
    const data = { price: 1234567890000000000n.toString(), assetId: ASSET_ID }
    expect(describe_('NotifyPricePoolPerAsset', data)).to.equal(`Update asset price to 1${DECIMAL}234568`)
    expect(describe_('NotifyPricePoolPerAsset', data, { assets: { [ASSET_ID]: { symbol: 'USDC' } } })).to.equal(
      `Update USDC price to 1${DECIMAL}234568`
    )
  })

  it('keeps every digit of a price above the safe integer range', () => {
    const data = { price: (12345678901234567n * 10n ** 18n).toString() }
    expect(describe_('NotifyPricePoolPerShare', data, { token: { symbol: 'X' } })).to.equal(
      `Update X price to 12${GROUP}345${GROUP}678${GROUP}901${GROUP}234${GROUP}567${DECIMAL}000000`
    )
  })

  it('NotifyShareMetadata', () => {
    expect(describe_('NotifyShareMetadata', {})).to.equal('Update share metadata')
  })

  it('InitiateTransferShares and ExecuteTransferShares scale with the context decimals and name the destination', () => {
    const data = { amount: 5_000000n.toString() }
    const ctx = {
      token: { name: 'USDC', symbol: 'USDC' },
      toBlockchain: { id: '1', centrifugeId: 1 as const, network: 'ethereum' },
      tokenDecimals: 6,
    }
    expect(describe_('InitiateTransferShares', data, ctx)).to.equal(
      `Initiate transfer of 5${DECIMAL}000000 USDC to Ethereum`
    )
    expect(describe_('ExecuteTransferShares', data, ctx)).to.equal(`Transfer 5${DECIMAL}000000 USDC to Ethereum`)
    expect(describe_('ExecuteTransferShares', {})).to.equal('Transfer shares')
  })

  it('UpdateRestriction tells an added member from a removed one, and a freeze from an unfreeze, naming the investor', () => {
    const member = (validUntil?: string) => ({
      decodedPayload: { type: 'Member', data: { user: ADDRESS, validUntil } },
    })
    expect(describe_('UpdateRestriction', member('4294967295'))).to.equal(`Add ${SHORT} as investor`)
    expect(describe_('UpdateRestriction', member('1798761600'), { at: 1797000000 })).to.equal(
      `Add ${SHORT} as investor until 2027-01-01`
    )
    expect(describe_('UpdateRestriction', member('1798761600'))).to.equal(
      `Set membership of ${SHORT} to end 2027-01-01`
    )
    // The app removes an investor by ending the membership a minute after the message.
    expect(describe_('UpdateRestriction', member('1797000060'), { at: 1797000000 })).to.equal(
      `Remove ${SHORT} as investor`
    )
    expect(describe_('UpdateRestriction', member('0'))).to.equal(`Remove ${SHORT} as investor`)
    // Without the end the change is named without claiming either side.
    expect(describe_('UpdateRestriction', member())).to.equal(`Update investor membership of ${SHORT}`)
    expect(describe_('UpdateRestriction', { decodedPayload: { type: 'Freeze', data: { user: ADDRESS } } })).to.equal(
      `Freeze investor ${SHORT}`
    )
    expect(describe_('UpdateRestriction', { decodedPayload: { type: 'Unfreeze', data: { user: ADDRESS } } })).to.equal(
      `Unfreeze investor ${SHORT}`
    )
    expect(describe_('UpdateRestriction', { decodedPayload: { type: 'Other' } })).to.equal(
      'Update restriction (unknown type)'
    )
  })

  it('UpdateVault reads the kind, and an update without one', () => {
    const ctx = { token: { symbol: 'ANEMOY' } }
    expect(describe_('UpdateVault', { kind: 0 }, ctx)).to.equal('Deploy ANEMOY vault')
    expect(describe_('UpdateVault', { kind: 1 }, ctx)).to.equal('Link ANEMOY vault')
    expect(describe_('UpdateVault', { kind: 2 }, ctx)).to.equal('Unlink ANEMOY vault')
    expect(describe_('UpdateVault', {})).to.equal('Update vault')
    // A kind the SDK does not know is named, never read as an unlink.
    expect(describe_('UpdateVault', { kind: 7 }, ctx)).to.equal('Update ANEMOY vault (kind 7)')
  })

  it('UpdateAssets reads an increase, a decrease and a sync, the amount raw when the asset decimals are unknown', () => {
    const base = { assetId: ASSET_ID, amount: '2500000' }
    expect(describe_('UpdateAssets', { ...base, isIncrease: true })).to.equal(
      'Increase holding of asset ID 311...577 by 2500000 (raw)'
    )
    expect(describe_('UpdateAssets', { ...base, isIncrease: false })).to.equal(
      'Decrease holding of asset ID 311...577 by 2500000 (raw)'
    )
    expect(describe_('UpdateAssets', base)).to.equal(
      'Increase or Decrease (unknown) holding of asset ID 311...577 by 2500000 (raw)'
    )
    expect(describe_('UpdateAssets', { ...base, amount: '0' })).to.equal('Sync holding of asset ID 311...577')
    expect(describe_('UpdateAssets', {})).to.equal('Update holding of asset')
    expect(
      describe_(
        'UpdateAssets',
        { ...base, isIncrease: true },
        { assets: { [ASSET_ID]: { symbol: 'USDC', decimals: 6 } } }
      )
    ).to.equal(`Increase holding of USDC by 2${DECIMAL}500000`)
  })

  it('UpdateShares reads an issuance, a revocation and a sync, scaled by the pool token decimals', () => {
    const pool = { tokens: [{ symbol: 'JTRSY', decimals: 6 }] }
    expect(describe_('UpdateShares', { shares: '1500000', isIssuance: true }, { pool })).to.equal(
      `Issue 1${DECIMAL}500000 JTRSY`
    )
    expect(describe_('UpdateShares', { shares: '1500000', isIssuance: false }, { pool })).to.equal(
      `Revoke 1${DECIMAL}500000 JTRSY`
    )
    expect(describe_('UpdateShares', { shares: '0' }, { pool })).to.equal('Sync JTRSY shares')
    expect(describe_('UpdateShares', {})).to.equal('Update shares')
  })

  it('UpdateShares takes the symbol and decimals of the share class it names before the pool first token', () => {
    const scId = '0x00010000000000060000000000000002'
    const context = {
      pool: { tokens: [{ symbol: 'JTRSY', decimals: 6 }] },
      shareClasses: { [scId]: { symbol: 'JAAA', decimals: 18 } },
    }
    expect(
      describe_(
        'UpdateShares',
        { scId: scId.toUpperCase().replace('0X', '0x'), shares: '2000000000000000000', isIssuance: true },
        context
      )
    ).to.equal(`Issue 2${DECIMAL}000000 JAAA`)
    expect(describe_('NotifyShareClass', { scId }, context)).to.equal('Deploy share token JAAA')
  })

  it('Request and RequestCallback keep the app order vocabulary', () => {
    const request = (type: string) => describe_('Request', { decodedPayload: { type, data: { investor: ADDRESS } } })
    const callback = (type: string) => describe_('RequestCallback', { decodedPayload: { type } })
    expect(request('DepositRequest')).to.equal(`Investment by ${SHORT}`)
    expect(request('RedeemRequest')).to.equal(`Redemption by ${SHORT}`)
    expect(request('CancelDepositRequest')).to.equal(`Cancel investment by ${SHORT}`)
    expect(request('CancelRedeemRequest')).to.equal(`Cancel redemption by ${SHORT}`)
    expect(callback('IssuedShares')).to.equal('Executed investment')
    expect(callback('RevokedShares')).to.equal('Executed redemption')
    expect(callback('FulfilledDepositRequest')).to.equal('Unlock investment')
    expect(callback('FulfilledRedeemRequest')).to.equal('Unlock redemption')
    expect(callback('FulfilledCancelDepositRequest')).to.equal('Unlock cancel investment')
    expect(callback('ApprovedDeposits')).to.equal('Approved deposits')
    expect(describe_('Request', {})).to.equal('Request')
    expect(describe_('RequestCallback', {})).to.equal('Request callback')
  })

  it('SetRequestManager', () => {
    expect(describe_('SetRequestManager', { manager: ADDRESS })).to.equal(`Set ${SHORT} as request manager`)
    expect(describe_('SetRequestManager', {})).to.equal('Set request manager')
  })

  it('ManagerCallFromHub without a resolved target names the target', () => {
    expect(describe_('ManagerCallFromHub', { target: ADDRESS, payload: '0x01' })).to.equal(`Manager call to ${SHORT}`)
    expect(describe_('ManagerCallFromHub', {})).to.equal('Manager call')
  })

  it('ManagerCallFromHub with a resolved target reads its payload, and falls back to the target when it cannot', () => {
    const payload = encodeAbiParameters([{ type: 'uint8' }, { type: 'address' }], [1, ADDRESS.slice(0, 42) as any])
    expect(describe_('ManagerCallFromHub', { target: ADDRESS, payload }, { managerCallTarget: 'supervisor' })).to.equal(
      `Remove ${SHORT} as sentinel`
    )
    expect(
      describe_('ManagerCallFromHub', { target: ADDRESS, payload: '0x01' }, { managerCallTarget: 'supervisor' })
    ).to.equal(`Manager call to ${SHORT}`)
  })

  it('ManagerCallFromSpoke names target and sender, or reads the payload with a resolved target', () => {
    expect(describe_('ManagerCallFromSpoke', { target: ADDRESS, sender: ADDRESS })).to.equal(
      `Manager call to ${SHORT} from ${SHORT}`
    )
    const payload = encodeAbiParameters(
      [{ type: 'bytes16' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'uint64' }],
      ['0x00010000000000060000000000000001', BigInt(ASSET_ID), 2n * 10n ** 18n, 1n]
    )
    expect(
      describe_(
        'ManagerCallFromSpoke',
        { target: ADDRESS, sender: ADDRESS, payload },
        { managerCallTarget: 'oracleValuation', token: { symbol: 'JTRSY' } }
      )
    ).to.equal(`Update asset ID 311...577 price of JTRSY to 2${DECIMAL}000000`)
  })

  it('UpdateManager reads the manager kind and whether it is added or removed', () => {
    expect(describe_('UpdateManager', { kind: 3, who: ADDRESS, canManage: true })).to.equal(
      `Add ${SHORT} as bridger manager`
    )
    expect(describe_('UpdateManager', { kind: '0', who: ADDRESS, canManage: false })).to.equal(
      `Remove ${SHORT} as adapter manager`
    )
    expect(describe_('UpdateManager', { kind: 2 })).to.equal('Update spoke manager')
  })

  it('SetPolicy', () => {
    expect(describe_('SetPolicy', { policy: ADDRESS })).to.equal(`Set ${SHORT} as pool policy`)
    expect(describe_('SetPolicy', {})).to.equal('Set pool policy')
  })

  it('AuthorizeSpokeCall and UnauthorizeSpokeCall name the selector', () => {
    expect(describe_('AuthorizeSpokeCall', { payload: '0x12345678abcdef' })).to.equal('Authorize spoke call 0x12345678')
    expect(describe_('UnauthorizeSpokeCall', { payload: '0x12345678' })).to.equal('Unauthorize spoke call 0x12345678')
    expect(describe_('AuthorizeSpokeCall', {})).to.equal('Authorize spoke call')
  })

  it('RecoverTokens, UpdateShareHook, UpdateContract and UpdateBalanceSheetManager (v3.2)', () => {
    expect(describe_('RecoverTokens', { target: ADDRESS })).to.equal(`Recover tokens from ${SHORT}`)
    expect(describe_('UpdateShareHook', { hook: ADDRESS })).to.equal(`Update share hook to ${SHORT}`)
    expect(describe_('UpdateContract', { target: ADDRESS })).to.equal(`Call to ${SHORT}`)
    expect(describe_('UpdateBalanceSheetManager', { who: ADDRESS, canManage: true })).to.equal(
      `Add ${SHORT} as balance sheet manager`
    )
    expect(describe_('UpdateBalanceSheetManager', { who: ADDRESS, canManage: false })).to.equal(
      `Remove ${SHORT} as balance sheet manager`
    )
    expect(describe_('RecoverTokens', {})).to.equal('Recover tokens')
  })

  it('UpdateHoldingAmount (v3.2) reads like UpdateAssets', () => {
    expect(describe_('UpdateHoldingAmount', { assetId: ASSET_ID, amount: '5', isIncrease: true })).to.equal(
      'Increase holding of asset ID 311...577 by 5 (raw)'
    )
  })

  it('MaxAssetPriceAge and SetMaxAssetPriceAge read the asset and the age', () => {
    expect(describe_('SetMaxAssetPriceAge', { assetId: ASSET_ID, maxPriceAge: '86400' })).to.equal(
      'Set max price age of asset ID 311...577 to 1 day'
    )
    expect(describe_('MaxAssetPriceAge', { assetId: ASSET_ID, maxPriceAge: 7200 })).to.equal(
      'Set max price age of asset ID 311...577 to 2 hours'
    )
    expect(describe_('SetMaxAssetPriceAge', {})).to.equal('Set max price age of asset')
  })

  it('MaxSharePriceAge and SetMaxSharePriceAge read the share token and the age', () => {
    expect(describe_('SetMaxSharePriceAge', { maxPriceAge: '172800' }, { token: { symbol: 'JTRSY' } })).to.equal(
      'Set max price age of JTRSY to 2 days'
    )
    expect(describe_('MaxSharePriceAge', { maxPriceAge: '45' })).to.equal('Set max price age of share to 45 seconds')
  })

  it('UpdateGatewayManager (v3.1)', () => {
    expect(describe_('UpdateGatewayManager', { who: ADDRESS, canManage: true })).to.equal(
      `Add ${SHORT} as gateway manager`
    )
    expect(describe_('UpdateGatewayManager', {})).to.equal('Update gateway manager')
  })

  it('TrustedContractUpdate and UntrustedContractUpdate (v3.1)', () => {
    expect(describe_('TrustedContractUpdate', { target: ADDRESS })).to.equal(`Contract update to ${SHORT}`)
    expect(describe_('UntrustedContractUpdate', { target: ADDRESS, sender: ADDRESS })).to.equal(
      `Untrusted contract update to ${SHORT} from ${SHORT}`
    )
  })

  it('never prints a placeholder for a missing field', () => {
    for (const messageType of Object.keys(CROSSCHAIN_MESSAGE_DESCRIPTION_COMPLETE)) {
      expect(describe_(messageType, {}), messageType).not.to.contain('??')
      expect(describe_(messageType, undefined), messageType).not.to.contain('??')
    }
  })

  it('un-camel-cases unknown message types instead of throwing', () => {
    expect(describe_('SomeBrandNewMessage', {})).to.equal('Some brand new message')
  })

  it('reports description completeness per message type', () => {
    expect(isCrosschainMessageDescriptionComplete('NotifyPool')).to.equal(true)
    expect(isCrosschainMessageDescriptionComplete('UpdateShares')).to.equal(true)
    expect(isCrosschainMessageDescriptionComplete('ManagerCallFromHub')).to.equal(true)
    expect(isCrosschainMessageDescriptionComplete('Nonexistent')).to.equal(false)
  })
})

describe('crosschainMessageFields', () => {
  it('reads a decoded list, such as an adapter list, as one row of its short values with the whole list to copy', () => {
    const a = '0x000000000000000000000000ab00000000000000000000000000000000000001'
    const b = '0x000000000000000000000000ab00000000000000000000000000000000000002'
    const fields = crosschainMessageFields({
      messageType: 'SetPoolAdapters',
      data: { adapterList: [a, b], threshold: 2, emptyList: [] },
    })
    expect(fields).to.deep.equal([
      { key: 'adapterList', label: 'Adapter list', value: '0x0000...0001, 0x0000...0002', copyValue: `${a}, ${b}` },
      { key: 'threshold', label: 'Threshold', value: '2' },
    ])
  })

  it('labels each field, reads a price as 18 decimals and shortens long hex with the full value to copy', () => {
    const fields = crosschainMessageFields({
      messageType: 'NotifyPricePoolPerShare',
      data: JSON.stringify({
        poolId: '281474976710657',
        scId: '0x00010000000000010000000000000001',
        price: '2000000000000000000',
        timestamp: '',
      }),
    })
    expect(fields).to.deep.equal([
      { key: 'poolId', label: 'Pool ID', value: '281474976710657' },
      {
        key: 'scId',
        label: 'Share class ID',
        value: '0x0001...0001',
        copyValue: '0x00010000000000010000000000000001',
      },
      { key: 'price', label: 'Price', value: `2${DECIMAL}000000` },
    ])
  })

  it('leaves an amount in its smallest unit and labels camel-cased names', () => {
    expect(
      crosschainMessageFields({ messageType: 'SetMaxAssetPriceAge', data: { maxPriceAge: 86400, assetId: ASSET_ID } })
    ).to.deep.equal([
      { key: 'maxPriceAge', label: 'Max price age', value: '86400' },
      { key: 'assetId', label: 'Asset ID', value: ASSET_ID },
    ])
  })

  it('flattens a nested payload into dotted keys and leaves out empty values', () => {
    expect(
      crosschainMessageFields({
        messageType: 'Request',
        data: { decodedPayload: { type: 'DepositRequest', data: { investor: ADDRESS, amount: '5', note: null } } },
      })
    ).to.deep.equal([
      { key: 'decodedPayload.type', label: 'Kind', value: 'DepositRequest' },
      {
        key: 'decodedPayload.data.investor',
        label: 'Investor',
        value: '0xac4e...0000',
        copyValue: ADDRESS,
      },
      { key: 'decodedPayload.data.amount', label: 'Amount', value: '5' },
    ])
  })

  it('adds the decoded manager call after the message fields when the target kind is known', () => {
    const payload = encodeAbiParameters([{ type: 'uint8' }, { type: 'address' }], [0, ADDRESS.slice(0, 42) as any])
    const fields = crosschainMessageFields(
      { messageType: 'ManagerCallFromHub', data: { target: ADDRESS, payload } },
      { managerCallTarget: 'supervisor' }
    )
    expect(fields.map((field) => field.key)).to.deep.equal(['target', 'payload', 'call.action', 'call.sentinel'])
    expect(fields[2]).to.deep.equal({ key: 'call.action', label: 'Call', value: 'Add sentinel' })
    expect(fields[3]!.copyValue?.toLowerCase()).to.equal(ADDRESS.slice(0, 42))
  })

  it('reads nothing from data it cannot parse', () => {
    expect(crosschainMessageFields({ messageType: 'NotifyPool', data: 'not json' })).to.deep.equal([])
  })
})
