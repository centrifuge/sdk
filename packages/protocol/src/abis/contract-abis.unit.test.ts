import { describe, expect, it } from "vitest";
import {
  ABIS_V3_2,
  CONTRACT_ABIS_BY_VERSION,
  getContractAbis,
  STANDARD_ABIS,
} from "./index";
import {
  UnknownProtocolVersionError,
  UnsupportedForProtocolVersionError,
} from "../errors";
import { PROTOCOL_VERSION_V3_2 } from "../types";

describe("getContractAbis", () => {
  it("answers the v3.2 ABIs for v3.2, every key the ABIS_V3_2 entry", () => {
    const abis = getContractAbis(PROTOCOL_VERSION_V3_2);
    expect(CONTRACT_ABIS_BY_VERSION[PROTOCOL_VERSION_V3_2]).toBe(abis);
    expect(Object.keys(abis).sort()).toEqual(Object.keys(ABIS_V3_2).sort());
    for (const name of Object.keys(ABIS_V3_2) as (keyof typeof ABIS_V3_2)[]) {
      expect(abis[name]).toBe(ABIS_V3_2[name]);
    }
  });

  it("throws on reading SpokeRegistry for v3.2, which has no such contract", () => {
    const abis = getContractAbis(PROTOCOL_VERSION_V3_2);
    expect(() => abis.SpokeRegistry).toThrow(
      UnsupportedForProtocolVersionError,
    );
    expect(() => abis.SpokeRegistry).toThrow(
      "SpokeRegistry does not exist on protocol v3.2",
    );
  });

  it("throws for a version with no bundled set", () => {
    expect(() => getContractAbis("9.9")).toThrow(UnknownProtocolVersionError);
  });
});

describe("STANDARD_ABIS", () => {
  it("carries only the version-independent interfaces", () => {
    expect(Object.keys(STANDARD_ABIS).sort()).toEqual([
      "Currency",
      "ERC6909",
      "Multicall",
    ]);
  });
});
