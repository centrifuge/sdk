import { describe, expect, it } from "vitest";
import { API_V3_UNWRAP, apiV3Document } from "./api-v3";
import { PUBLIC_API_RESOLVERS } from "./public-api";

const CTX = { entry: "offRampAddresses", dimensionCap: 1000 };
const PARAMS = {
  tokenId: "0x00010000000000070000000000000001",
  centrifugeId: "1",
};
const ASSET = "0x00000000000000000000000000000000000000a1";
const RECEIVERS = [
  "0x00000000000000000000000000000000000000b1",
  "0x00000000000000000000000000000000000000b2",
  "0x00000000000000000000000000000000000000b3",
] as const;
const FLAGS = [true, false, null] as const;

const EXPECTED = [
  { receiverAddress: RECEIVERS[0], isEnabled: true },
  { receiverAddress: RECEIVERS[1], isEnabled: false },
  { receiverAddress: RECEIVERS[2], isEnabled: false },
].map((row) => ({ assetAddress: ASSET, ...row, asset: { id: "42" } }));

describe("offRampAddresses over graphql", () => {
  it("public-api selects `isEnabled` and reads a null flag as false", async () => {
    const documents: string[] = [];
    const rows = await PUBLIC_API_RESOLVERS.offRampAddresses!(
      async (document: string) => {
        documents.push(document);
        return {
          offRampAddresses: {
            nodes: RECEIVERS.map((receiverAddress, i) => ({
              centrifugeId: "1",
              assetAddress: ASSET,
              receiverAddress,
              isEnabled: FLAGS[i],
              asset: { id: 42 },
            })),
          },
        };
      },
      PARAMS,
      CTX,
    );

    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatch(/\bisEnabled\b/);
    expect(rows).toEqual(EXPECTED);
  });

  it("api-v3 selects `isEnabled` and reads a null flag as false", () => {
    expect(apiV3Document("offRampAddresses", PARAMS)).toMatch(/\bisEnabled\b/);

    const rows = API_V3_UNWRAP.offRampAddresses({
      offRampAddresss: {
        items: RECEIVERS.map((receiverAddress, i) => ({
          assetAddress: ASSET,
          receiverAddress,
          isEnabled: FLAGS[i],
          asset: { id: "42" },
        })),
      },
    });

    expect(rows).toEqual(EXPECTED);
  });
});
