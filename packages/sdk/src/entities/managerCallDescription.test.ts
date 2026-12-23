import {
  ABIS_V3_3,
  encodeAccountingTokenMinterPayload,
  encodeAdapterFailoverStewardPayload,
  encodeBaseTransferHookPayload,
  encodeBatchRequestManagerPayload,
  encodeOnchainPMPolicyPayload,
  encodeOnOffRampPayload,
  encodeOracleValuationFeederPayload,
  encodeQueueManagerPayload,
  encodeShareManagerPayload,
  encodeShareTokenRegistrarPayload,
  encodeSyncManagerPayload,
  encodeTokenBridgeGasLimitsPayload,
} from '@centrifuge/protocol'
import { expect } from 'chai'
import { encodeAbiParameters, parseAbiParameters, zeroAddress } from 'viem'
import type { HexString } from '../types/index.js'
import type { CrosschainMessageDescriptionContext } from './crosschainMessageDescription.js'
import { decodeManagerCall, describeManagerCall, managerCallFields } from './managerCallDescription.js'

// Each payload below is encoded with the tuple the target's `fromHub` / `fromSpoke` decodes in centrifuge/protocol,
// and each kind byte is that target's enum value, so a reordered enum or a changed tuple fails here.

const SC_ID = '0x00010000000000060000000000000001' as HexString
const ASSET = (6n << 112n) + 1n // USDC registered on centrifugeId 6
const WHO = '0xac4e6f1234567890abcdef1234567890abcd0032' as HexString
const WHO32 = `${WHO}000000000000000000000000` as HexString
const SHORT = '0xac4...032'

const parts = new Intl.NumberFormat(undefined, { useGrouping: true }).formatToParts(1234567.1)
const DECIMAL = parts.find((part) => part.type === 'decimal')?.value ?? '.'
const GROUP = parts.find((part) => part.type === 'group')?.value ?? ','

const context: CrosschainMessageDescriptionContext = {
  shareClasses: { [SC_ID]: { symbol: 'JTRSY', decimals: 6 } },
  assets: { [ASSET.toString()]: { symbol: 'USDC', decimals: 6 } },
  networks: { 1: 'ethereum', 6: 'base' },
  poolCurrency: { symbol: 'USD', decimals: 18 },
}

const enc = (types: string, values: readonly unknown[]) => encodeAbiParameters(parseAbiParameters(types), values as any)

describe('describeManagerCall', () => {
  describe('navManager (INAVManager.ManagerCall)', () => {
    it('0 SetNavHook', () => {
      expect(describeManagerCall('navManager', enc('uint8, address', [0, WHO]), context)).to.equal(
        `Set NAV hook to ${SHORT}`
      )
    })
    it('1 InitializeNetwork', () => {
      expect(describeManagerCall('navManager', enc('uint8, uint16', [1, 6]), context)).to.equal(
        'Initialize NAV of Base'
      )
    })
    it('2 InitializeHolding names the share class, the asset and the network the asset ID carries', () => {
      const payload = enc('uint8, bytes16, uint128', [2, SC_ID, ASSET])
      expect(describeManagerCall('navManager', payload, context)).to.equal('Initialize JTRSY holding of USDC on Base')
      expect(describeManagerCall('navManager', payload, {})).to.equal(
        'Initialize share class 0x0001...0001 holding of asset ID 311...577 on network 6'
      )
    })
    it('3 InitializeLiability', () => {
      expect(describeManagerCall('navManager', enc('uint8, bytes16, uint128', [3, SC_ID, ASSET]), context)).to.equal(
        'Initialize JTRSY liability of USDC on Base'
      )
    })
    it('4 UpdateHoldingValuation', () => {
      const payload = enc('uint8, bytes16, uint128, address', [4, SC_ID, ASSET, WHO])
      expect(describeManagerCall('navManager', payload, context)).to.equal(
        `Set valuation of JTRSY holding of USDC to ${SHORT}`
      )
    })
    it('5 CloseGainLoss', () => {
      expect(describeManagerCall('navManager', enc('uint8, uint16', [5, 1]), context)).to.equal(
        'Close gain and loss of Ethereum'
      )
    })
    it('6 UpdateManager', () => {
      expect(
        describeManagerCall('navManager', enc('uint8, uint16, bytes32, bool', [6, 6, WHO32, true]), context)
      ).to.equal(`Add ${SHORT} as NAV manager on Base`)
      expect(
        describeManagerCall('navManager', enc('uint8, uint16, bytes32, bool', [6, 6, WHO32, false]), context)
      ).to.equal(`Remove ${SHORT} as NAV manager on Base`)
    })
    it('7 SetDefaultValuation', () => {
      expect(describeManagerCall('navManager', enc('uint8, address', [7, WHO]), context)).to.equal(
        `Set default valuation to ${SHORT}`
      )
    })
    it('8 SetAccountMetadata', () => {
      expect(describeManagerCall('navManager', enc('uint8, uint256, bytes', [8, 42n, '0x1234']), context)).to.equal(
        'Set metadata of account 42'
      )
    })
    it('fromSpoke reads only the two initializations', () => {
      const holding = enc('uint8, bytes16, uint128', [2, SC_ID, ASSET])
      expect(describeManagerCall('navManager', holding, context, 'fromSpoke')).to.equal(
        'Initialize JTRSY holding of USDC on Base'
      )
      expect(describeManagerCall('navManager', enc('uint8, address', [0, WHO]), context, 'fromSpoke')).to.equal(
        undefined
      )
    })
  })

  describe('bridgeCircuitBreaker (IBridgeCircuitBreaker.ConfigKind)', () => {
    it('0 SetPaused', () => {
      expect(
        describeManagerCall('bridgeCircuitBreaker', enc('uint8, bytes16, bool', [0, SC_ID, true]), context)
      ).to.equal('Pause share transfers of JTRSY')
      expect(
        describeManagerCall('bridgeCircuitBreaker', enc('uint8, bytes16, bool', [0, SC_ID, false]), context)
      ).to.equal('Unpause share transfers of JTRSY')
    })
    it('1 SetRateLimit is per origin chain, in share decimals', () => {
      const payload = enc('uint8, bytes16, uint16, uint128, uint32', [1, SC_ID, 6, 1_000_000_000000n, 86400])
      expect(describeManagerCall('bridgeCircuitBreaker', payload, context)).to.equal(
        `Set rate limit of JTRSY from Base: 1${GROUP}000${GROUP}000${DECIMAL}000000 per 1 day`
      )
    })
    it('1 SetRateLimit reads the uint128 maximum as unlimited, and raw shares without their decimals', () => {
      const max = enc('uint8, bytes16, uint16, uint128, uint32', [1, SC_ID, 6, 2n ** 128n - 1n, 86400])
      expect(describeManagerCall('bridgeCircuitBreaker', max, context)).to.equal(
        'Set rate limit of JTRSY from Base: unlimited per 1 day'
      )
      const raw = enc('uint8, bytes16, uint16, uint128, uint32', [1, SC_ID, 6, 5n, 86400])
      expect(describeManagerCall('bridgeCircuitBreaker', raw, {})).to.equal(
        'Set rate limit of share class 0x0001...0001 from network 6: 5 (raw) per 1 day'
      )
    })
    it('2 AuthorizeTransfer and 3 CancelTransferAuthorizations', () => {
      const key = (kind: number) =>
        enc('uint8, bytes16, uint16, uint16, bytes32, bytes32, uint128', [kind, SC_ID, 1, 6, WHO32, WHO32, 5_000000n])
      expect(describeManagerCall('bridgeCircuitBreaker', key(2), context)).to.equal(
        `Authorize transfer of 5${DECIMAL}000000 JTRSY from ${SHORT} on Ethereum to ${SHORT} on Base`
      )
      // The uint128 maximum is a number here, not "unlimited": only a limit reads that way.
      const max = enc('uint8, bytes16, uint16, uint16, bytes32, bytes32, uint128', [
        2,
        SC_ID,
        1,
        6,
        WHO32,
        WHO32,
        2n ** 128n - 1n,
      ])
      expect(describeManagerCall('bridgeCircuitBreaker', max, context)).to.not.include('unlimited')
      expect(describeManagerCall('bridgeCircuitBreaker', key(3), context)).to.equal(
        `Cancel transfer authorizations of 5${DECIMAL}000000 JTRSY from ${SHORT} on Ethereum to ${SHORT} on Base`
      )
    })
  })

  it('tokenBridge reads its gas limits, with no kind byte', () => {
    expect(
      describeManagerCall('tokenBridge', enc('bytes16, uint128, uint128', [SC_ID, 100000n, 200000n]), context)
    ).to.equal('Set bridge gas of JTRSY to 100000 here and 200000 on the remote chain')
  })

  it('adapterFailover (IAdapterFailover.HubCall)', () => {
    expect(describeManagerCall('adapterFailover', enc('uint8, uint16', [0, 6]), context)).to.equal(
      'Cancel adapter failover on Base'
    )
    expect(describeManagerCall('adapterFailover', enc('uint8, address, bool', [1, WHO, true]), context)).to.equal(
      `Add ${SHORT} as adapter steward`
    )
  })

  it('supervisor (TrustedCall)', () => {
    expect(describeManagerCall('supervisor', enc('uint8, address', [0, WHO]), context)).to.equal(
      `Add ${SHORT} as sentinel`
    )
    expect(describeManagerCall('supervisor', enc('uint8, address', [1, WHO]), context)).to.equal(
      `Remove ${SHORT} as sentinel`
    )
  })

  it('accountingToken reads a minter, with no kind byte', () => {
    expect(describeManagerCall('accountingToken', enc('bytes32, bool', [WHO32, true]), context)).to.equal(
      `Add ${SHORT} as accounting token minter`
    )
  })

  it('onOffRamp (IOnOffRamp.TrustedCall)', () => {
    expect(describeManagerCall('onOffRamp', enc('uint8, uint128, bool', [0, ASSET, true]), context)).to.equal(
      'Enable onramp of USDC'
    )
    expect(describeManagerCall('onOffRamp', enc('uint8, bytes32, bool', [1, WHO32, false]), context)).to.equal(
      `Remove ${SHORT} as ramp relayer`
    )
    expect(
      describeManagerCall('onOffRamp', enc('uint8, uint128, bytes32, bool', [2, ASSET, WHO32, true]), context)
    ).to.equal(`Enable offramp of USDC to ${SHORT}`)
    expect(
      describeManagerCall('onOffRamp', enc('uint8, uint128, uint128, bytes32', [3, ASSET, 2_500000n, WHO32]), context)
    ).to.equal(`Withdraw 2${DECIMAL}500000 USDC to ${SHORT}`)
    // Without the asset decimals the amount stays, raw, rather than dropping out of a withdrawal.
    expect(
      describeManagerCall('onOffRamp', enc('uint8, uint128, uint128, bytes32', [3, ASSET, 2_500000n, WHO32]), {})
    ).to.equal(`Withdraw 2500000 (raw) asset ID 311...577 to ${SHORT}`)
  })

  it('queueManager reads its config, with no kind byte', () => {
    expect(describeManagerCall('queueManager', enc('bytes16, uint64, uint64', [SC_ID, 3600n, 0n]), context)).to.equal(
      'Set queue of JTRSY to a minimum delay of 1 hour'
    )
  })

  it('shareManager (IShareManager.ManagerCall)', () => {
    const call = (kind: number) => enc('uint8, bytes16, bytes32, uint128', [kind, SC_ID, WHO32, 7_000000n])
    expect(describeManagerCall('shareManager', call(0), context)).to.equal(`Issue 7${DECIMAL}000000 JTRSY to ${SHORT}`)
    expect(describeManagerCall('shareManager', call(1), context)).to.equal(
      `Revoke 7${DECIMAL}000000 JTRSY from ${SHORT}`
    )
  })

  it('slippageGuard reads its limit in pool currency, with no kind byte', () => {
    expect(
      describeManagerCall('slippageGuard', enc('bytes16, uint128, uint32', [SC_ID, 10n ** 21n, 86400]), context)
    ).to.equal(`Set slippage limit of JTRSY: 1${GROUP}000${DECIMAL}000000 USD loss per 1 day`)
    expect(describeManagerCall('slippageGuard', enc('bytes16, uint128, uint32', [SC_ID, 0n, 86400]), context)).to.equal(
      'Disable slippage limit of JTRSY'
    )
  })

  it('shareTokenRegistrar (IShareTokenRegistrar.RegistrarCall)', () => {
    expect(
      describeManagerCall('shareTokenRegistrar', enc('uint8, bytes16, address', [0, SC_ID, WHO]), context)
    ).to.equal(`Set transfer hook of JTRSY to ${SHORT}`)
    // A hook the context names reads by its name, so a move to the freely transferable hook is plain.
    expect(
      describeManagerCall('shareTokenRegistrar', enc('uint8, bytes16, address', [0, SC_ID, WHO]), {
        ...context,
        contracts: { [WHO.toLowerCase()]: 'freely transferable hook' },
      })
    ).to.equal(`Set transfer hook of JTRSY to freely transferable hook (${SHORT})`)
    expect(
      describeManagerCall(
        'shareTokenRegistrar',
        enc('uint8, bytes16, uint128, address', [1, SC_ID, ASSET, WHO]),
        context
      )
    ).to.equal(`Set JTRSY vault for USDC to ${SHORT}`)
    expect(
      describeManagerCall(
        'shareTokenRegistrar',
        enc('uint8, bytes16, uint128, address', [1, SC_ID, ASSET, zeroAddress]),
        context
      )
    ).to.equal('Clear JTRSY vault for USDC')
    expect(
      describeManagerCall('shareTokenRegistrar', enc('uint8, bytes16, address, bool', [2, SC_ID, WHO, false]), context)
    ).to.equal(`Revoke full control (ward) of JTRSY from ${SHORT}`)
    expect(
      describeManagerCall('shareTokenRegistrar', enc('uint8, bytes16, address, bool', [2, SC_ID, WHO, true]), context)
    ).to.equal(`Grant full control (ward) of JTRSY to ${SHORT}`)
  })

  it('transferHook (IBaseTransferHook.TrustedCall) reads the kind after the share class', () => {
    expect(
      describeManagerCall('transferHook', enc('bytes16, uint8, bytes32, bool', [SC_ID, 0, WHO32, true]), context)
    ).to.equal(`Add ${SHORT} as hook manager of JTRSY`)
  })

  it('subsidyManager reads a native withdrawal, with no kind byte', () => {
    expect(describeManagerCall('subsidyManager', enc('bytes32, uint256', [WHO32, 5n * 10n ** 17n]), context)).to.equal(
      `Withdraw 0${DECIMAL}500000 subsidy to ${SHORT}`
    )
  })

  it('oracleValuation reads a feeder from the hub and a price from a spoke', () => {
    expect(describeManagerCall('oracleValuation', enc('uint16, bytes32, bool', [6, WHO32, true]), context)).to.equal(
      `Add ${SHORT} as price feeder on Base`
    )
    expect(
      describeManagerCall(
        'oracleValuation',
        enc('bytes16, uint128, uint128, uint64', [SC_ID, ASSET, 10n ** 18n, 1n]),
        context,
        'fromSpoke'
      )
    ).to.equal(`Update USDC price of JTRSY to 1${DECIMAL}000000`)
  })

  describe('batchRequestManager (ManagerAction, 0 is Invalid)', () => {
    it('1 ApproveDeposits', () => {
      const payload = enc('uint8, bytes16, uint128, uint32, uint128, uint128, address', [
        1,
        SC_ID,
        ASSET,
        3,
        1_000000n,
        10n ** 18n,
        WHO,
      ])
      expect(describeManagerCall('batchRequestManager', payload, context)).to.equal(
        `Approve 1${DECIMAL}000000 USDC deposits of JTRSY (epoch 3)`
      )
    })
    it('2 ApproveRedeems', () => {
      const payload = enc('uint8, bytes16, uint128, uint32, uint128, uint128', [
        2,
        SC_ID,
        ASSET,
        4,
        2_000000n,
        10n ** 18n,
      ])
      expect(describeManagerCall('batchRequestManager', payload, context)).to.equal(
        `Approve 2${DECIMAL}000000 JTRSY redemptions for USDC (epoch 4)`
      )
    })
    it('3 IssueShares and 4 RevokeShares', () => {
      const call = (kind: number) =>
        enc('uint8, bytes16, uint128, uint32, uint128, uint128, address', [kind, SC_ID, ASSET, 5, 10n ** 18n, 0n, WHO])
      expect(describeManagerCall('batchRequestManager', call(3), context)).to.equal(
        `Issue JTRSY for USDC at 1${DECIMAL}000000 (epoch 5)`
      )
      expect(describeManagerCall('batchRequestManager', call(4), context)).to.equal(
        `Revoke JTRSY for USDC at 1${DECIMAL}000000 (epoch 5)`
      )
    })
    it('5 ForceCancelDepositRequest and 6 ForceCancelRedeemRequest', () => {
      const call = (kind: number) => enc('uint8, bytes16, bytes32, uint128, address', [kind, SC_ID, WHO32, ASSET, WHO])
      expect(describeManagerCall('batchRequestManager', call(5), context)).to.equal(
        `Force cancel investment of ${SHORT} in JTRSY`
      )
      expect(describeManagerCall('batchRequestManager', call(6), context)).to.equal(
        `Force cancel redemption of ${SHORT} in JTRSY`
      )
    })
    it('refuses kind 0', () => {
      expect(describeManagerCall('batchRequestManager', enc('uint8, bytes16', [0, SC_ID]), context)).to.equal(undefined)
    })
  })

  it('syncManager (IVaultManagers.TrustedCall) reads the kind after the share class', () => {
    expect(describeManagerCall('syncManager', enc('bytes16, uint8, bytes32', [SC_ID, 0, WHO32]), context)).to.equal(
      `Set valuation of JTRSY deposits to ${SHORT}`
    )
    expect(
      describeManagerCall('syncManager', enc('bytes16, uint8, uint128, uint128', [SC_ID, 1, ASSET, 3_000000n]), context)
    ).to.equal(`Set max reserve of JTRSY for USDC to 3${DECIMAL}000000`)
    expect(
      describeManagerCall(
        'syncManager',
        enc('bytes16, uint8, uint128, uint128', [SC_ID, 1, ASSET, 2n ** 128n - 1n]),
        context
      )
    ).to.equal('Set max reserve of JTRSY for USDC to unlimited')
  })

  it('returns undefined for a kind byte the target does not know and for a payload that does not decode', () => {
    expect(describeManagerCall('supervisor', enc('uint8, address', [2, WHO]), context)).to.equal(undefined)
    expect(describeManagerCall('navManager', '0x01', context)).to.equal(undefined)
    expect(describeManagerCall('navManager', 'not hex' as HexString, context)).to.equal(undefined)
    expect(describeManagerCall('tokenBridge', enc('uint8', [1]), context, 'fromSpoke')).to.equal(undefined)
  })
})

describe('decodeManagerCall', () => {
  it('names the call and its arguments, the kind byte left out', () => {
    expect(decodeManagerCall('navManager', enc('uint8, bytes16, uint128', [2, SC_ID, ASSET]))).to.deep.equal({
      kind: 'navManager',
      direction: 'fromHub',
      action: 'InitializeHolding',
      args: { scId: SC_ID, assetId: ASSET },
    })
  })
})

describe('managerCallFields', () => {
  it('lists the call and its arguments with names, amounts and addresses resolved', () => {
    const payload = enc('uint8, bytes16, uint16, uint128, uint32', [1, SC_ID, 6, 1_000000n, 3600])
    expect(managerCallFields('bridgeCircuitBreaker', payload, context)).to.deep.equal([
      { key: 'call.action', label: 'Call', value: 'Set rate limit' },
      { key: 'call.scId', label: 'Share class ID', value: '0x0001...0001', copyValue: SC_ID },
      { key: 'call.centrifugeId', label: 'Network', value: 'Base' },
      { key: 'call.max', label: 'Max', value: `1${DECIMAL}000000` },
      { key: 'call.windowSeconds', label: 'Window seconds', value: '1 hour' },
    ])
  })

  it('reads a bytes32 address in full behind its short form, and an asset by symbol', () => {
    const fields = managerCallFields(
      'onOffRamp',
      enc('uint8, uint128, bytes32, bool', [2, ASSET, WHO32, true]),
      context
    )
    expect(fields).to.deep.equal([
      { key: 'call.action', label: 'Call', value: 'Offramp' },
      { key: 'call.assetId', label: 'Asset ID', value: 'USDC', copyValue: ASSET.toString() },
      { key: 'call.receiver', label: 'Receiver', value: '0xac4e...0032', copyValue: WHO },
      { key: 'call.isEnabled', label: 'Is enabled', value: 'true' },
    ])
  })

  it('reads a transfer amount in share decimals and a ramp withdrawal in asset decimals, as the description does', () => {
    const transfer = enc('uint8, bytes16, uint16, uint16, bytes32, bytes32, uint128', [
      2,
      SC_ID,
      1,
      6,
      WHO32,
      WHO32,
      2_500000n,
    ])
    expect(
      managerCallFields('bridgeCircuitBreaker', transfer, context).find((f) => f.key === 'call.amount')
    ).to.deep.equal({ key: 'call.amount', label: 'Amount', value: `2${DECIMAL}500000` })
    const withdraw = enc('uint8, uint128, uint128, bytes32', [3, ASSET, 7_000000n, WHO32])
    expect(managerCallFields('onOffRamp', withdraw, context).find((f) => f.key === 'call.amount')).to.deep.equal({
      key: 'call.amount',
      label: 'Amount',
      value: `7${DECIMAL}000000`,
    })
  })

  it('reads the account of SetAccountMetadata as the ledger account number it is, not an address', () => {
    const payload = enc('uint8, uint256, bytes', [8, 10_003n, '0x1234'])
    expect(managerCallFields('navManager', payload, context).find((f) => f.key === 'call.account')).to.deep.equal({
      key: 'call.account',
      label: 'Account',
      value: '10003',
    })
  })

  it('is empty when the payload does not decode', () => {
    expect(managerCallFields('navManager', '0x01', context)).to.deep.equal([])
  })
})

describe('manager call targets in the v3.3 ABI set', () => {
  // A target the book carries an ABI for takes the call this module decodes for it.
  const takes = (abi: readonly unknown[], name: string) =>
    abi.some((item) => (item as { type?: string; name?: string }).type === 'function' && (item as any).name === name)

  it('every listed target has fromHub, and NAVManager and OracleValuation have fromSpoke', () => {
    const fromHub = [
      ABIS_V3_3.NAVManager,
      ABIS_V3_3.BridgeCircuitBreaker,
      ABIS_V3_3.TokenBridge,
      ABIS_V3_3.AdapterFailover,
      ABIS_V3_3.AccountingToken,
      ABIS_V3_3.OnOffRamp,
      ABIS_V3_3.QueueManager,
      ABIS_V3_3.ShareManager,
      ABIS_V3_3.ShareTokenRegistrar,
      ABIS_V3_3.OracleValuation,
      ABIS_V3_3.BatchRequestManager,
      ABIS_V3_3.SyncManager,
      ABIS_V3_3.RestrictionManager,
      ABIS_V3_3.OnchainPM,
    ]
    for (const abi of fromHub) expect(takes(abi, 'fromHub')).to.equal(true)
    expect(takes(ABIS_V3_3.NAVManager, 'fromSpoke')).to.equal(true)
    expect(takes(ABIS_V3_3.OracleValuation, 'fromSpoke')).to.equal(true)
  })
})

// The payloads the protocol package's builders send, read back. A builder that changes its tuple or kind byte without
// the decoder following fails here.
describe('decodeManagerCall reads what the protocol builders encode', () => {
  const ROOT = '0x5f1c3d2e4b6a798800112233445566778899aabbccddeeff0011223344556677' as HexString
  const REFUND = '0x00000000000000000000000000000000000000aa' as HexString
  const lower = (value: unknown): unknown => (typeof value === 'string' ? value.toLowerCase() : value)
  const read = (kind: Parameters<typeof decodeManagerCall>[0], payload: HexString) => {
    const call = decodeManagerCall(kind, payload)
    if (!call) throw new Error(`${kind} payload does not decode`)
    return { action: call.action, args: Object.fromEntries(Object.entries(call.args).map(([k, v]) => [k, lower(v)])) }
  }

  it('BatchRequestManager, every action', () => {
    const base = { scId: SC_ID, assetId: ASSET.toString(), epochId: '7', refundAddress: REFUND }
    expect(
      read(
        'batchRequestManager',
        encodeBatchRequestManagerPayload({
          ...base,
          kind: 'approveDeposits',
          approvedAssetAmount: '1000000',
          pricePoolPerAsset: '1000000000000000000',
        })
      )
    ).to.deep.equal({
      action: 'ApproveDeposits',
      args: {
        scId: SC_ID,
        assetId: ASSET,
        epoch: 7,
        approvedAssetAmount: 1000000n,
        price: 10n ** 18n,
        refund: REFUND,
      },
    })
    expect(
      read(
        'batchRequestManager',
        encodeBatchRequestManagerPayload({
          kind: 'approveRedeems',
          scId: SC_ID,
          assetId: ASSET.toString(),
          epochId: '7',
          approvedShareAmount: '5',
          pricePoolPerAsset: '2',
        })
      )
    ).to.deep.equal({
      action: 'ApproveRedeems',
      args: { scId: SC_ID, assetId: ASSET, epoch: 7, approvedShareAmount: 5n, price: 2n },
    })
    for (const [kind, action] of [
      ['issueShares', 'IssueShares'],
      ['revokeShares', 'RevokeShares'],
    ] as const) {
      expect(
        read(
          'batchRequestManager',
          encodeBatchRequestManagerPayload({ ...base, kind, pricePoolPerShare: '3', extraGasLimit: '4' })
        )
      ).to.deep.equal({
        action,
        args: { scId: SC_ID, assetId: ASSET, epoch: 7, price: 3n, extraGasLimit: 4n, refund: REFUND },
      })
    }
    for (const [kind, action] of [
      ['forceCancelDepositRequest', 'ForceCancelDepositRequest'],
      ['forceCancelRedeemRequest', 'ForceCancelRedeemRequest'],
    ] as const) {
      expect(
        read(
          'batchRequestManager',
          encodeBatchRequestManagerPayload({
            kind,
            scId: SC_ID,
            investor: WHO,
            assetId: ASSET.toString(),
            refundAddress: REFUND,
          })
        )
      ).to.deep.equal({ action, args: { scId: SC_ID, investor: WHO32, assetId: ASSET, refund: REFUND } })
    }
  })

  it('ShareTokenRegistrar, every call', () => {
    expect(
      read('shareTokenRegistrar', encodeShareTokenRegistrarPayload({ kind: 'setHook', scId: SC_ID, hook: WHO }))
    ).to.deep.equal({ action: 'SetHook', args: { scId: SC_ID, hook: WHO } })
    expect(
      read(
        'shareTokenRegistrar',
        encodeShareTokenRegistrarPayload({ kind: 'setVault', scId: SC_ID, assetId: ASSET.toString(), vault: WHO })
      )
    ).to.deep.equal({ action: 'SetVault', args: { scId: SC_ID, assetId: ASSET, vault: WHO } })
    expect(
      read(
        'shareTokenRegistrar',
        encodeShareTokenRegistrarPayload({ kind: 'updateWard', scId: SC_ID, ward: WHO, authorized: false })
      )
    ).to.deep.equal({ action: 'UpdateWard', args: { scId: SC_ID, ward: WHO, authorized: false } })
  })

  it('SyncManager, both calls', () => {
    expect(
      read('syncManager', encodeSyncManagerPayload({ kind: 'valuation', scId: SC_ID, valuation: WHO }))
    ).to.deep.equal({ action: 'Valuation', args: { scId: SC_ID, valuation: WHO32 } })
    expect(
      read(
        'syncManager',
        encodeSyncManagerPayload({ kind: 'maxReserve', scId: SC_ID, assetId: ASSET.toString(), maxReserve: '9' })
      )
    ).to.deep.equal({ action: 'MaxReserve', args: { scId: SC_ID, assetId: ASSET, maxReserve: 9n } })
  })

  it('a transfer hook', () => {
    expect(
      read(
        'transferHook',
        encodeBaseTransferHookPayload({ kind: 'updateHookManager', scId: SC_ID, manager: WHO, canManage: true })
      )
    ).to.deep.equal({ action: 'UpdateHookManager', args: { scId: SC_ID, manager: WHO32, canManage: true } })
  })

  it('OnOffRamp, every call', () => {
    expect(
      read('onOffRamp', encodeOnOffRampPayload({ kind: 'onramp', assetId: ASSET.toString(), enabled: true }))
    ).to.deep.equal({ action: 'Onramp', args: { assetId: ASSET, isEnabled: true } })
    expect(read('onOffRamp', encodeOnOffRampPayload({ kind: 'relayer', relayer: WHO, enabled: false }))).to.deep.equal({
      action: 'Relayer',
      args: { relayer: WHO32, isEnabled: false },
    })
    expect(
      read(
        'onOffRamp',
        encodeOnOffRampPayload({ kind: 'offramp', assetId: ASSET.toString(), receiver: WHO, enabled: true })
      )
    ).to.deep.equal({ action: 'Offramp', args: { assetId: ASSET, receiver: WHO32, isEnabled: true } })
    expect(
      read(
        'onOffRamp',
        encodeOnOffRampPayload({ kind: 'withdraw', assetId: ASSET.toString(), amount: '12', receiver: WHO })
      )
    ).to.deep.equal({ action: 'Withdraw', args: { assetId: ASSET, amount: 12n, receiver: WHO32 } })
  })

  it('ShareManager, issue and revoke', () => {
    for (const [kind, action] of [
      ['issue', 'Issue'],
      ['revoke', 'Revoke'],
    ] as const) {
      expect(
        read('shareManager', encodeShareManagerPayload({ kind, scId: SC_ID, account: WHO, shares: '100' }))
      ).to.deep.equal({ action, args: { scId: SC_ID, account: WHO32, shares: 100n } })
    }
  })

  it('QueueManager', () => {
    expect(
      read('queueManager', encodeQueueManagerPayload({ scId: SC_ID, minDelay: '3600', extraGasLimit: '50000' }))
    ).to.deep.equal({ action: 'UpdateQueueConfig', args: { scId: SC_ID, minDelay: 3600n, extraGasLimit: 50000n } })
  })

  it('OracleValuation feeder', () => {
    expect(
      read('oracleValuation', encodeOracleValuationFeederPayload({ centrifugeId: '6', feeder: WHO, canFeed: true }))
    ).to.deep.equal({ action: 'UpdateFeeder', args: { centrifugeId: 6, feeder: WHO32, canFeed: true } })
  })

  it('AccountingToken minter', () => {
    expect(read('accountingToken', encodeAccountingTokenMinterPayload({ minter: WHO, canMint: false }))).to.deep.equal({
      action: 'UpdateMinter',
      args: { who: WHO32, canMint: false },
    })
  })

  it('AdapterFailover steward', () => {
    expect(read('adapterFailover', encodeAdapterFailoverStewardPayload({ who: WHO, isSteward: true }))).to.deep.equal({
      action: 'UpdateSteward',
      args: { who: WHO, isSteward: true },
    })
  })

  it('TokenBridge gas limits', () => {
    expect(
      read(
        'tokenBridge',
        encodeTokenBridgeGasLimitsPayload({ scId: SC_ID, extraGasLimit: '1', remoteExtraGasLimit: '2' })
      )
    ).to.deep.equal({ action: 'UpdateGasLimits', args: { scId: SC_ID, extraGasLimit: 1n, remoteExtraGasLimit: 2n } })
  })

  it('OnchainPM policy, the payload buildPolicyUpdate sends', () => {
    const payload = encodeOnchainPMPolicyPayload({ strategist: WHO, root: ROOT })
    expect(read('onchainPM', payload)).to.deep.equal({
      action: 'UpdatePolicy',
      args: { strategist: WHO32, root: ROOT },
    })
    expect(describeManagerCall('onchainPM', payload, context)).to.equal(`Set policy root of ${SHORT} to 0x5f1c...6677`)
    expect(
      describeManagerCall('onchainPM', encodeOnchainPMPolicyPayload({ strategist: WHO, root: `0x${'0'.repeat(64)}` }))
    ).to.equal(`Clear policy root of ${SHORT}`)
    expect(managerCallFields('onchainPM', payload, context)).to.deep.equal([
      { key: 'call.action', label: 'Call', value: 'Update policy' },
      { key: 'call.strategist', label: 'Strategist', value: '0xac4e...0032', copyValue: WHO },
      { key: 'call.root', label: 'Root', value: '0x5f1c...6677', copyValue: ROOT },
    ])
  })
})
