import { describe, expect, it } from "vitest";
import { MessageManifestMissingError } from "../errors";
import {
  emptyMessage,
  emptyMessageV3_3,
  manifestMessagePayload,
  MessageArgumentError,
  MessageType,
  MessageTypeV3_3,
  messageV3_3,
} from "../messages";
import type { BuiltProtocolCall } from "../types";
import {
  resolveV3_3TestContext,
  V3_3_HUB_CENTRIFUGE_ID,
  V3_3_POOL_ID,
  V3_3_SPOKE_CENTRIFUGE_ID,
} from "./__fixtures__/v3_3-registry";
import {
  assertMessageManifestCoversHubCalls,
  builders,
  uncoveredMessageDestinations,
} from "./index";

const POOL_ID = V3_3_POOL_ID;
const SC_ID = "0x00010000000000010001000000000001";
const SPOKE_ASSET_ID = ((2n << 112n) + 1n).toString();
const HUB_ASSET_ID = ((1n << 112n) + 1n).toString();
const REFUND = "0x6Bcb240d3e1f1C4321ECAFFDacB45691DC03bE5D";
const WHO = "0x19f46D8130e610C6C0f0116EA40Fb781dEFaDE93";
const OTHER = "0xA4A7Bb3831958463b3FE3E27A6a160F764341953";

const hub = resolveV3_3TestContext();
const spoke = resolveV3_3TestContext(POOL_ID, V3_3_SPOKE_CENTRIFUGE_ID);

const withoutManifest = (built: BuiltProtocolCall): BuiltProtocolCall => ({
  ...built,
  messages: undefined,
});

describe("manifestMessagePayload", () => {
  it("prices a v3.2 descriptor on a v3.3 call under its v3.3 ordinal, so NotifyPricePoolPerShare is not priced as NotifyPricePoolPerAsset", () => {
    const payload = manifestMessagePayload(
      { type: MessageType.NotifyPricePoolPerShare, poolId: POOL_ID },
      "3.3",
    );
    expect(Number.parseInt(payload.slice(2, 4), 16)).toBe(
      MessageTypeV3_3.NotifyPricePoolPerShare,
    );
    expect(MessageTypeV3_3.NotifyPricePoolPerShare).toBe(7);
    expect(payload).toBe(
      emptyMessageV3_3(MessageTypeV3_3.NotifyPricePoolPerShare, POOL_ID),
    );
  });

  it("keeps the v3.2 bytes on a v3.2 call", () => {
    const message = { type: MessageType.UpdateRestriction, poolId: POOL_ID };
    expect(manifestMessagePayload(message, "3.2")).toBe(
      emptyMessage(MessageType.UpdateRestriction, POOL_ID),
    );
  });

  it("encodes the extra gas a v3.3 message carries, so the fee covers it", () => {
    const payload = manifestMessagePayload(
      messageV3_3(MessageTypeV3_3.ManagerCallFromHub, POOL_ID, 150_000n),
      "3.3",
    );
    expect(payload).toBe(
      emptyMessageV3_3(
        MessageTypeV3_3.ManagerCallFromHub,
        POOL_ID,
        undefined,
        150_000n,
      ),
    );
    expect(payload).not.toBe(
      emptyMessageV3_3(MessageTypeV3_3.ManagerCallFromHub, POOL_ID),
    );
  });

  it("refuses a v3.3-only message on a v3.2 call and a v3.2 message v3.3 removed", () => {
    expect(() =>
      manifestMessagePayload(
        messageV3_3(MessageTypeV3_3.ManagerCallFromHub, POOL_ID),
        "3.2",
      ),
    ).toThrow(MessageArgumentError);
    expect(() =>
      manifestMessagePayload(
        { type: MessageType.TrustedContractUpdate, poolId: POOL_ID },
        "3.3",
      ),
    ).toThrow(MessageArgumentError);
  });
});

describe("v3.3 builders declare a message for every remote chain their Hub calls reach", () => {
  const cases: Record<string, () => BuiltProtocolCall> = {
    "deployVault (sync, remote spoke)": () =>
      builders.deployVault(hub, {
        poolId: POOL_ID,
        scId: SC_ID,
        assetId: SPOKE_ASSET_ID,
        kind: "syncDeposit",
        refundAddress: REFUND,
        spoke,
        vaultAddress: WHO,
      }),
    "updateVaults (link, unlink, max reserve)": () =>
      builders.updateVaults(hub, {
        poolId: POOL_ID,
        refundAddress: REFUND,
        spoke,
        link: [{ scId: SC_ID, assetId: SPOKE_ASSET_ID, vaultAddress: WHO }],
        unlink: [{ scId: SC_ID, assetId: SPOKE_ASSET_ID, vaultAddress: OTHER }],
        maxReserve: { scId: SC_ID, assetId: SPOKE_ASSET_ID, amount: "5" },
      }),
    "updateVault (link)": () =>
      builders.updateVault(hub, {
        poolId: POOL_ID,
        scId: SC_ID,
        assetId: SPOKE_ASSET_ID,
        vaultOrFactory: WHO,
        kind: "link",
        refundAddress: REFUND,
        spoke,
      }),
    updateBalanceSheetManagers: () =>
      builders.updateBalanceSheetManagers(hub, {
        poolId: POOL_ID,
        refundAddress: REFUND,
        updates: [
          { centrifugeId: "2", address: WHO, canManage: true },
          { centrifugeId: "1", address: OTHER, canManage: true },
        ],
      }),
    "registerOnOffRamp (remote)": () =>
      builders.registerOnOffRamp(
        hub,
        {
          poolId: POOL_ID,
          scId: SC_ID,
          centrifugeId: "2",
          address: WHO,
          refundAddress: REFUND,
        },
        spoke,
      ),
    updateMember: () =>
      builders.updateMember(hub, {
        poolId: POOL_ID,
        scId: SC_ID,
        centrifugeId: "2",
        address: WHO,
        validUntil: "1800000000",
        refundAddress: REFUND,
      }),
    "updateSharePrice (notifies a spoke)": () =>
      builders.updateSharePrice(hub, {
        poolId: POOL_ID,
        scId: SC_ID,
        pricePerShare: "1000000000000000000",
        computedAt: "1800000000",
        notifyNetworks: ["2"],
        refundAddress: REFUND,
      }),
  };

  for (const [name, build] of Object.entries(cases)) {
    it(`${name}: covered, and refused once its manifest is dropped`, () => {
      const built = build();
      expect(uncoveredMessageDestinations(hub, built)).toEqual([]);
      expect(() =>
        assertMessageManifestCoversHubCalls(hub, built),
      ).not.toThrow();
      expect(uncoveredMessageDestinations(hub, withoutManifest(built))).toEqual(
        [V3_3_SPOKE_CENTRIFUGE_ID],
      );
      expect(() =>
        assertMessageManifestCoversHubCalls(hub, withoutManifest(built)),
      ).toThrow(MessageManifestMissingError);
    });
  }
});

describe("uncoveredMessageDestinations", () => {
  it("does not require a message for a Hub call on the sending chain itself", () => {
    const built = builders.updateBalanceSheetManagers(hub, {
      poolId: POOL_ID,
      refundAddress: REFUND,
      updates: [{ centrifugeId: "1", address: WHO, canManage: true }],
    });
    expect(uncoveredMessageDestinations(hub, withoutManifest(built))).toEqual(
      [],
    );
  });

  it("passes an order managerCall to the hub's own BatchRequestManager with a hub-chain asset", () => {
    const built = builders.approveDeposits(hub, {
      poolId: POOL_ID,
      scId: SC_ID,
      approvals: [
        {
          assetId: HUB_ASSET_ID,
          epochId: "1",
          approvedAssetAmount: "1000000",
          pricePoolPerAsset: "1000000000000000000",
        },
      ],
    });
    expect(built.messages).toEqual({});
    expect(uncoveredMessageDestinations(hub, built)).toEqual([]);
  });

  it("leaves a spoke-side call to its builder's manifest", () => {
    const built = builders.crosschainTransferShares(spoke, {
      poolId: POOL_ID,
      scId: SC_ID,
      destinationCentrifugeId: String(V3_3_HUB_CENTRIFUGE_ID),
      receiver: WHO,
      amount: "10",
      refundAddress: REFUND,
      senderAddress: WHO,
    });
    expect(uncoveredMessageDestinations(spoke, withoutManifest(built))).toEqual(
      [],
    );
  });
});

describe("crosschainTransferShares on 3.3", () => {
  it("declares the v3.3 InitiateTransferShares to the hub from a spoke", () => {
    const built = builders.crosschainTransferShares(spoke, {
      poolId: POOL_ID,
      scId: SC_ID,
      destinationCentrifugeId: String(V3_3_HUB_CENTRIFUGE_ID),
      receiver: WHO,
      amount: "10",
      refundAddress: REFUND,
      senderAddress: WHO,
    });
    expect(built.messages).toEqual({
      [V3_3_HUB_CENTRIFUGE_ID]: [
        messageV3_3(MessageTypeV3_3.InitiateTransferShares, POOL_ID),
      ],
    });
  });

  it("declares the v3.3 ExecuteTransferShares to the destination from the hub", () => {
    const built = builders.crosschainTransferShares(hub, {
      poolId: POOL_ID,
      scId: SC_ID,
      destinationCentrifugeId: String(V3_3_SPOKE_CENTRIFUGE_ID),
      receiver: WHO,
      amount: "10",
      refundAddress: REFUND,
      senderAddress: WHO,
    });
    expect(built.messages).toEqual({
      [V3_3_SPOKE_CENTRIFUGE_ID]: [
        messageV3_3(MessageTypeV3_3.ExecuteTransferShares, POOL_ID),
      ],
    });
  });
});
