import { builders, manifestMessagePayload, type BuiltProtocolCall } from '@centrifuge/protocol'
import { expect } from 'chai'
import { ctx, HUB, pool33Id, scId33, SPOKE, spokeAssetId, who } from '../tests/hubGroup.js'
import type { HexString } from '../types/index.js'
import { emptyMessage } from '../types/transaction.js'
import { deriveHubCallMessages, parseHubCall } from './hubCallMessages.js'
import { mergeMessages } from './transaction.js'

// private-api prices the manifest `@centrifuge/protocol`'s v3.3 builders declare. The SDK's entities declare their own
// for the same Hub calls (`deriveHubCallMessages`). Both must hand `GasService` the same bytes per remote destination,
// or one route under- or over-pays. A destination on the hub chain is a local call and is priced by neither.

const hub = ctx(pool33Id, '3.3')
const spoke = ctx(pool33Id, '3.3', SPOKE)
const scope = { poolId: pool33Id, batchRequestManager: hub.addresses.batchRequestManager! }
const poolId = pool33Id.raw.toString()
const refundAddress = who
const vault = '0x1111111111111111111111111111111111111111'

function protocolPayloads(built: BuiltProtocolCall): Record<number, HexString[]> {
  return Object.fromEntries(
    Object.entries(built.messages ?? {})
      .filter(([cid]) => Number(cid) !== HUB)
      .map(([cid, messages]) => [cid, messages.map((message) => manifestMessagePayload(message, '3.3'))])
  )
}

function sdkPayloads(built: BuiltProtocolCall): Record<number, HexString[]> {
  const merged = mergeMessages(
    (built.calls ?? []).map((call) => deriveHubCallMessages(parseHubCall(call.data, pool33Id), scope))
  )
  return Object.fromEntries(
    Object.entries(merged)
      .filter(([cid]) => Number(cid) !== HUB)
      .map(([cid, messages]) => [cid, messages.map((message) => emptyMessage(message, '3.3'))])
  )
}

const cases: Record<string, () => BuiltProtocolCall> = {
  'deployVault (sync deposit)': () =>
    builders.deployVault(hub, {
      poolId,
      scId: scId33.raw,
      assetId: spokeAssetId.toString(),
      kind: 'syncDeposit',
      refundAddress,
      spoke,
      vaultAddress: vault,
    }),
  'deployVault (async)': () =>
    builders.deployVault(hub, {
      poolId,
      scId: scId33.raw,
      assetId: spokeAssetId.toString(),
      kind: 'async',
      refundAddress,
      spoke,
      vaultAddress: vault,
    }),
  'updateVaults (link, unlink and max reserve)': () =>
    builders.updateVaults(hub, {
      poolId,
      refundAddress,
      spoke,
      link: [{ scId: scId33.raw, assetId: spokeAssetId.toString(), vaultAddress: vault }],
      unlink: [{ scId: scId33.raw, assetId: spokeAssetId.toString(), vaultAddress: who }],
      maxReserve: { scId: scId33.raw, assetId: spokeAssetId.toString(), amount: '5' },
    }),
  updateBalanceSheetManagers: () =>
    builders.updateBalanceSheetManagers(hub, {
      poolId,
      refundAddress,
      updates: [
        { centrifugeId: String(SPOKE), address: who, canManage: true },
        { centrifugeId: String(HUB), address: who, canManage: true },
      ],
    }),
  registerOnOffRamp: () =>
    builders.registerOnOffRamp(
      hub,
      { poolId, scId: scId33.raw, centrifugeId: String(SPOKE), address: who, refundAddress },
      spoke
    ),
  updateMember: () =>
    builders.updateMember(hub, {
      poolId,
      scId: scId33.raw,
      centrifugeId: String(SPOKE),
      address: who,
      validUntil: '1800000000',
      refundAddress,
    }),
  freezeMember: () =>
    builders.freezeMember(hub, { poolId, scId: scId33.raw, centrifugeId: String(SPOKE), address: who, refundAddress }),
  'updateSharePrice (notifying the spoke)': () =>
    builders.updateSharePrice(hub, {
      poolId,
      scId: scId33.raw,
      pricePerShare: '1000000000000000000',
      computedAt: '1800000000',
      notifyNetworks: [String(SPOKE)],
      refundAddress,
    }),
  approveDeposits: () =>
    builders.approveDeposits(hub, {
      poolId,
      scId: scId33.raw,
      refundAddress,
      approvals: [
        {
          assetId: spokeAssetId.toString(),
          epochId: '1',
          approvedAssetAmount: '1000000',
          pricePoolPerAsset: '1000000000000000000',
        },
      ],
    }),
  issueShares: () =>
    builders.issueShares(hub, {
      poolId,
      scId: scId33.raw,
      refundAddress,
      issuances: [{ assetId: spokeAssetId.toString(), fromEpochId: '1', pricesPoolPerShare: ['1000000000000000000'] }],
    }),
}

describe('protocol v3.3 manifests against the SDK entities', () => {
  for (const [name, build] of Object.entries(cases)) {
    it(`${name}: prices the same payloads per remote destination as the SDK declares`, () => {
      const built = build()
      const sdk = sdkPayloads(built)
      expect(Object.keys(sdk)).to.not.be.empty
      expect(protocolPayloads(built)).to.deep.equal(sdk)
    })
  }
})
