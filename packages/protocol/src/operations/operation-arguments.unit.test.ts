import { describe, expect, it } from "vitest";
import {
  OPERATION_ARGUMENTS,
  operationArgumentsError,
  operationById,
} from "./index";

const ADDRESS = `0x${"ab".repeat(20)}`;

describe("operation arguments", () => {
  it("names only operations of the catalogue", () => {
    for (const operation of Object.keys(OPERATION_ARGUMENTS)) {
      expect(operationById(operation), operation).toBeDefined();
    }
  });

  it.each([
    ["updateSharePrice", { pricePerShare: "1000000000000000000" }],
    ["approveDeposits", { assetId: "281474976710657", amount: "1000000" }],
    ["approveRedeems", { assetId: "281474976710657", amount: "5" }],
    [
      "issueSharesDirect",
      { centrifugeId: "1", address: ADDRESS, shares: "250000000000000000000" },
    ],
  ] as const)("accepts well-formed arguments of %s", (operation, args) => {
    expect(operationArgumentsError(operation, args)).toBeNull();
  });

  it("refuses a mixed-case address with a bad checksum, as the builders do", () => {
    expect(
      operationArgumentsError("issueSharesDirect", {
        centrifugeId: "1",
        address: `0x${"aB".repeat(20)}`,
        shares: "1",
      }),
    ).toMatch(/^address /);
  });

  it("refuses a missing argument and an extra one", () => {
    expect(
      operationArgumentsError("approveDeposits", { assetId: "1" }),
    ).toMatch(/^amount /);
    expect(
      operationArgumentsError("updateSharePrice", {
        pricePerShare: "1",
        poolId: "1",
      }),
    ).toMatch(/takes no argument poolId/);
  });

  it.each([
    ["a number", 1000],
    ["a decimal", "1.5"],
    ["a negative", "-1"],
    ["zero", "0"],
    ["a leading zero", "01"],
    ["hex", "0x10"],
    ["more than uint128 holds", "1".repeat(40)],
  ])("refuses an amount that is %s", (_label, amount) => {
    expect(
      operationArgumentsError("approveRedeems", { assetId: "1", amount }),
    ).toMatch(/^amount /);
  });

  it("refuses a centrifugeId that is not a decimal and an address the builders would refuse", () => {
    expect(
      operationArgumentsError("issueSharesDirect", {
        centrifugeId: "base",
        address: ADDRESS,
        shares: "1",
      }),
    ).toMatch(/^centrifugeId /);
    expect(
      operationArgumentsError("issueSharesDirect", {
        centrifugeId: "1",
        address: "0x1234",
        shares: "1",
      }),
    ).toMatch(/^address /);
  });
});
