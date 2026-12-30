import { describe, expect, it } from "vitest";
import { MessageTypeV3_3, VAULT_UPDATE_SUBTYPE } from "../messages";
import { BuilderArgumentMismatchError } from "../errors";
import type { OnboardSpokeInput } from "./builders";
import {
  MIGRATION_LIGHT_CALL_GAS,
  onboardSpokeMessages,
} from "./onboard-messages";

const POOL_ID = "281474976710665";
const SC_ID = "0x00010000000000090001000000000001";
const SC_ID_2 = "0x00010000000000090002000000000001";
const ADDRESS = "0x9e5bb55ebf25a1afec2aeab98e8c06ce9a262729";

const empty: OnboardSpokeInput = {
  scIds: [],
  seedQueueScIds: [],
  registerVaults: [],
  configureVaults: [],
  assetPrices: [],
  ramps: [],
  rampConfigs: [],
  hookManagers: [],
  linkGas: "1415000",
  registerGas: "300000",
  configureGas: "250000",
  hookManagersGas: "220000",
  assetPriceGas: "180000",
  spokeManagersGas: "260000",
  seedGas: "640000",
  seedQueueGas: "150000",
  finalizeGas: "400000",
  seedEscrow: false,
  finalize: false,
  totalTokens: "0",
  totalRegistered: "0",
  totalConfigured: "0",
  totalRamps: "0",
  totalHookGrants: "0",
  totalShareQueues: "0",
  totalAssetPrices: "0",
  totalRampConfigs: "0",
};

const vault = (link: boolean) => ({
  scId: SC_ID,
  assetId: "1",
  factory: ADDRESS,
  vault: ADDRESS,
  link,
});

const relay = (extraGasLimit: bigint) => ({
  protocolVersion: "3.3",
  type: MessageTypeV3_3.ManagerCallFromHub,
  poolId: POOL_ID,
  extraGasLimit,
});
const light = relay(MIGRATION_LIGHT_CALL_GAS);

describe("onboardSpokeMessages", () => {
  it("sends nothing for a slice that carries nothing", () => {
    expect(onboardSpokeMessages(POOL_ID, empty)).toEqual([]);
  });

  it("follows executeOnboardSpoke's order for a class window, each relay with its own budget", () => {
    const messages = onboardSpokeMessages(POOL_ID, {
      ...empty,
      scIds: [SC_ID, SC_ID_2],
      seedQueueScIds: [SC_ID],
      assetPrices: [{ scId: SC_ID, assetId: "1" }],
      registerVaults: [vault(true), vault(false)],
      configureVaults: [vault(true)],
    });
    expect(messages).toEqual([
      relay(1_415_000n),
      relay(150_000n),
      {
        protocolVersion: "3.3",
        type: MessageTypeV3_3.NotifyPricePoolPerShare,
        poolId: POOL_ID,
      },
      {
        protocolVersion: "3.3",
        type: MessageTypeV3_3.NotifyPricePoolPerShare,
        poolId: POOL_ID,
      },
      relay(180_000n),
      relay(300_000n),
      relay(300_000n),
      {
        protocolVersion: "3.3",
        type: MessageTypeV3_3.UpdateVault,
        poolId: POOL_ID,
        extraGasLimit: MIGRATION_LIGHT_CALL_GAS,
        subtype: VAULT_UPDATE_SUBTYPE.link,
      },
      relay(250_000n),
    ]);
  });

  it("prices each ramp with its setup budget, its manager grant and its minter grant", () => {
    const ramp = {
      scId: SC_ID,
      instance: ADDRESS,
      v32Instance: ADDRESS,
      extraGasLimit: "1470000",
      rampAssets: [],
    };
    const messages = onboardSpokeMessages(POOL_ID, {
      ...empty,
      ramps: [ramp, ramp],
      rampConfigs: [
        {
          scId: SC_ID,
          instance: ADDRESS,
          v32Instance: ADDRESS,
          config: "0x00",
        },
      ],
    });
    const manager = {
      protocolVersion: "3.3",
      type: MessageTypeV3_3.UpdateManager,
      poolId: POOL_ID,
    };
    expect(messages).toEqual([
      relay(1_470_000n),
      manager,
      light,
      relay(1_470_000n),
      manager,
      light,
      light,
      light,
    ]);
  });

  it("adds the hook manager checks, the escrow seed and the two finalize relays on the last slice", () => {
    const messages = onboardSpokeMessages(POOL_ID, {
      ...empty,
      hookManagers: [
        { scId: SC_ID, hook: ADDRESS, managers: [ADDRESS, ADDRESS] },
      ],
      seedEscrow: true,
      finalize: true,
    });
    expect(messages).toEqual([
      relay(220_000n),
      light,
      light,
      relay(640_000n),
      relay(260_000n),
      relay(400_000n),
    ]);
  });

  it("notifies only the classes with a computed hub price when they are named, as the contract does", () => {
    const notify = {
      protocolVersion: "3.3",
      type: MessageTypeV3_3.NotifyPricePoolPerShare,
      poolId: POOL_ID,
    };
    const input = { ...empty, scIds: [SC_ID, SC_ID_2] };
    expect(
      onboardSpokeMessages(POOL_ID, input, [SC_ID_2.toUpperCase()]),
    ).toEqual([relay(1_415_000n), notify]);
    expect(onboardSpokeMessages(POOL_ID, input, [])).toEqual([
      relay(1_415_000n),
    ]);
    expect(onboardSpokeMessages(POOL_ID, input)).toEqual([
      relay(1_415_000n),
      notify,
      notify,
    ]);
  });

  it("refuses a budget that is not a uint128 instead of pricing it as zero", () => {
    expect(() =>
      onboardSpokeMessages(POOL_ID, {
        ...empty,
        scIds: [SC_ID],
        linkGas: "-1",
      }),
    ).toThrow(BuilderArgumentMismatchError);
  });
});
