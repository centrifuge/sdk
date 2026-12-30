import { describe, expect, it } from "vitest";
import { catalogue } from "./catalogue";

describe("membership change entries", () => {
  it("investorMembershipChanges takes one to twenty accounts, a page of at most 200 and a strict before cursor", () => {
    const account = {
      centrifugeId: "1",
      address: "0x000000000000000000000000000000000000dEaD",
    };
    const params = { poolId: "281474976710657", accounts: [account] };
    const before = {
      at: "2026-01-02T03:04:05.000000Z",
      id: `1:0x${"ab".repeat(32)}:7`,
    };
    expect(
      catalogue.investorMembershipChanges.params.parse({
        ...params,
        limit: 200,
        before,
      }),
    ).toEqual({ ...params, limit: 200, before });
    expect(() =>
      catalogue.investorMembershipChanges.params.parse({ ...params, limit: 0 }),
    ).toThrow();
    expect(() =>
      catalogue.investorMembershipChanges.params.parse({
        ...params,
        limit: 201,
      }),
    ).toThrow();
    expect(() =>
      catalogue.investorMembershipChanges.params.parse(params),
    ).toThrow();
    expect(() =>
      catalogue.investorMembershipChanges.params.parse({
        ...params,
        accounts: Array.from({ length: 21 }, () => account),
        limit: 10,
      }),
    ).toThrow();
    expect(() =>
      catalogue.investorMembershipChanges.params.parse({
        ...params,
        accounts: [],
        limit: 10,
      }),
    ).toThrow();
    expect(() =>
      catalogue.investorMembershipChanges.params.parse({
        ...params,
        limit: 10,
        before: { at: "yesterday", id: "x" },
      }),
    ).toThrow();
  });

  it("membershipChangesSince needs an ISO olderThan, caps the page at 500 and takes a projected sequence as after", () => {
    const olderThan = "2026-01-02T03:04:05Z";
    expect(
      catalogue.membershipChangesSince.params.parse({
        olderThan,
        limit: 500,
        after: "42",
      }),
    ).toEqual({ olderThan, limit: 500, after: "42" });
    expect(() =>
      catalogue.membershipChangesSince.params.parse({ olderThan, limit: 0 }),
    ).toThrow();
    expect(() =>
      catalogue.membershipChangesSince.params.parse({ olderThan, limit: 501 }),
    ).toThrow();
    expect(() =>
      catalogue.membershipChangesSince.params.parse({ limit: 10 }),
    ).toThrow();
    expect(() =>
      catalogue.membershipChangesSince.params.parse({
        olderThan: "now",
        limit: 10,
      }),
    ).toThrow();
    for (const after of ["-1", "1.5", "0x10", "", "1".repeat(20)]) {
      expect(() =>
        catalogue.membershipChangesSince.params.parse({
          olderThan,
          limit: 10,
          after,
        }),
      ).toThrow();
    }
    expect(() =>
      catalogue.membershipChangesSince.params.parse({
        olderThan,
        limit: 10,
        after: { at: olderThan, id: "1:0x:1" },
      }),
    ).toThrow();
  });
});
