import { describe, expect, it, vi } from "vitest";
import { catalogue } from "../core/catalogue";
import type { PoolRoleRow } from "../core/sdk-types";
import { sdkCatalogue, type SdkQueryName } from "../core/sdk-catalogue";
import {
  API_V3_DOCUMENTS,
  API_V3_UNWRAP,
  API_V3_VARIABLES,
  apiV3Document,
} from "./api-v3";
import { createGraphqlQueries, UnsupportedQueryError } from "./adapter";
import { blockedEntries, isPublicApiSupported } from "./capabilities";
import { PUBLIC_API_RESOLVERS } from "./public-api";

const entryNames = Object.keys(sdkCatalogue) as SdkQueryName[];

describe("SDK query catalogue", () => {
  it("names every entry consistently with its key", () => {
    for (const name of entryNames) {
      expect(sdkCatalogue[name].name).toBe(name);
    }
  });

  it("covers all 51 catalogue entries", () => {
    // One entry per read the SDK makes. `closedInvestments` and
    // `closedRedemptions` each issue two documents (epoch and per-investor), so
    // they count twice; `Centrifuge._deployments` reads two collections in one
    // document and counts once. A new entry changes this count and gets a
    // resolver and a capability row.
    expect(entryNames).toHaveLength(51);
  });

  it("rejects unknown params on every entry (.strict())", () => {
    for (const name of entryNames) {
      const result = sdkCatalogue[name].params.safeParse({ nope: true });
      expect(result.success, `${name} accepted an unknown key`).toBe(false);
    }
  });

  it("refuses a non-canonical decimal id, like the backend catalogue", () => {
    // Both catalogues spell these three params the same way, so they cannot
    // disagree about which id a caller named. The mechanism is the same on
    // both sides: every consumer of one of these strings either `BigInt`s it
    // or compares it as TEXT, and `BigInt("007")` is `7n` — so a non-canonical
    // spelling answers about a different id rather than failing.
    const tokenId = "0x00010000000000010001000000000001";

    for (const bad of ["007", "01", "00", " 1", ""]) {
      expect(
        sdkCatalogue.poolManagers.params.safeParse({ poolId: bad }).success,
        `poolManagers accepted poolId ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        sdkCatalogue.merkleProofManagers.params.safeParse({
          poolId: bad,
          centrifugeId: "1",
        }).success,
        `merkleProofManagers accepted poolId ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        sdkCatalogue.assetRegistrations.params.safeParse({ centrifugeId: bad })
          .success,
        `assetRegistrations accepted centrifugeId ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        sdkCatalogue.onOffRampManagers.params.safeParse({
          centrifugeId: bad,
          tokenId,
        }).success,
        `onOffRampManagers accepted centrifugeId ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        sdkCatalogue.redeemOrdersByEpoch.params.safeParse({
          tokenId,
          assetId: bad,
          index: 1,
        }).success,
        `redeemOrdersByEpoch accepted assetId ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        sdkCatalogue.epochRedeemOrders.params.safeParse({
          tokenId,
          assetId: bad,
        }).success,
        `epochRedeemOrders accepted assetId ${JSON.stringify(bad)}`,
      ).toBe(false);
    }

    // `"0"` stays valid: `poolIdFromShareClassId` in `rest/routes.ts` derives
    // exactly it from the zero share-class id (`rest.unit.test.ts` pins that),
    // so refusing it would break a derivation the SDK relies on.
    expect(
      sdkCatalogue.poolManagers.params.safeParse({ poolId: "0" }).success,
    ).toBe(true);
  });

  it("documents the name overlap with the backend catalogue instead of colliding", () => {
    // The backend catalogue returns normalized chain_v1 rows; the SDK
    // catalogue returns the api-v3 wire shapes its entities parse. Reconciling
    // them is per-vertical work; this test pins the overlap so a NEW collision
    // cannot appear silently.
    //
    // Deliberately name-only: the two catalogues' params and results evolve
    // independently until they are reconciled, so a backend-side schema change
    // to a shared name (an optional `limit` added to `poolManagers` and
    // `whitelistedInvestors`, say) is a no-op here and must not fail this
    // test. Only a new shared *name* is a signal that needs attention.
    const overlap = Object.keys(catalogue).filter((name) =>
      (entryNames as string[]).includes(name),
    );
    expect(overlap.sort()).toEqual([
      // `blockchains`, `tokenInstances`, `assetRegistrations`,
      // `holdingEscrows` and `onOffRampManagers` exist in the backend
      // catalogue under the frozen SDK result shapes, so these five names
      // overlap *and* agree field for field (asserted at the type level in
      // `catalogue.unit.test.ts`). They are the entries where the
      // reconciliation this test tracks has happened.
      "assetRegistrations",
      // The five Basin reads (backend#629 Stage 2a). The names overlap
      // deliberately: both catalogues describe the same `chain_v1` basin
      // tables, and the SDK RESULT types mirror the backend ones field for
      // field so the two adapters stay comparable.
      //
      // One difference is intentional: the SDK's `basinRedeemRequests` params
      // add optional `redeemer` / `requestId` narrowing that the adapter
      // applies client-side. The RESULT shapes now agree, including the
      // nested `redeemOrder` and `redeemOrderLinkAmbiguous` (Stage 2b).
      "basinDebt",
      "basinDebtChanges",
      "basinFees",
      "basinRedeemRequests",
      "basinSwaps",
      "blockchains",
      // These three exist under the SDK's own names. `poolAdapters` agrees
      // field for field; the two crosschain entries share the name and most of
      // the shape, but their PARAMS deliberately differ — the backend side
      // requires `poolId` (the `@PoolMembers()` scope) where the SDK entry
      // carries an untyped `filter` record and an optional pool.
      "crosschainMessage",
      "crosschainMessages",
      "deployments",
      // The invest mirror of the redeem pair below, with the same split:
      // `epochInvestOrders` agrees field for field, `investOrderState` shares
      // only the name and the params because the backend side is BLOCKED on
      // the corrupted `invest_order.account` column.
      "epochInvestOrders",
      // These two exist under the SDK's own names. `epochRedeemOrders` agrees
      // field for field (asserted at the type level in
      // `catalogue.unit.test.ts`); `redeemOrderState` shares only the name and
      // the params, because the backend side is BLOCKED on the corrupted
      // `redeem_order.account` column and declares `never` as its result until
      // Embrio's decode is fixed.
      "epochRedeemOrders",
      "holdingEscrows",
      "investOrderState",
      "investorTransactions",
      // These four exist under the SDK's own names, all agreeing field for
      // field (asserted at the type level in `catalogue.unit.test.ts`).
      // `onOffRampManagers` is shared with the holdings vertical, which reads
      // the same entry rather than declaring a second one.
      "merkleProofManagers",
      "offRampAddresses",
      "onOffRampManagers",
      "onOffRampRelayers",
      "onRampAssets",
      "poolAdapters",
      "poolManagers",
      "pools",
      "redeemOrderState",
      "tokenInstances",
      "whitelistedInvestors",
    ]);
  });
});

describe("api-v3 adapter", () => {
  it("has a document, a variable mapper and an unwrapper for every entry", () => {
    for (const name of entryNames) {
      expect(API_V3_DOCUMENTS[name], `${name} document`).toBeDefined();
      expect(typeof API_V3_VARIABLES[name], `${name} variables`).toBe(
        "function",
      );
      expect(typeof API_V3_UNWRAP[name], `${name} unwrap`).toBe("function");
    }
  });

  it("follows a per-share-class closed-order read's cursor to the last page", async () => {
    const scId = `0x${"1".repeat(32)}`;
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        investOrders: {
          items: [{ account: "0xa" }, { account: "0xb" }],
          pageInfo: { hasNextPage: true, endCursor: "c2" },
        },
      })
      .mockResolvedValueOnce({
        investOrders: {
          items: [{ account: "0xc" }],
          pageInfo: { hasNextPage: false, endCursor: "c3" },
        },
      });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    const rows = (await query("closedInvestOrders", {
      tokenId: scId,
    })) as any[];
    expect(rows.map((r) => r.account)).toEqual(["0xa", "0xb", "0xc"]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]![1]).toEqual({ scId, after: undefined });
    expect(execute.mock.calls[1]![1]).toEqual({ scId, after: "c2" });
  });

  it("builds the dynamic documents from their call params", () => {
    const positions = apiV3Document("tokenInstancePositions", {
      balanceGt: "1",
      holderAddress: "0xabc",
      centrifugeIds: ["1"],
    });
    expect(positions).toContain("balance_gt: $balance_gt");
    expect(positions).toContain("accountAddress_contains: $holderAddress");
    expect(positions).toContain("centrifugeId_in: $centrifugeIds");

    const minimal = apiV3Document("tokenInstancePositions", {});
    expect(minimal).not.toContain("balance_gt");
    expect(minimal).toContain("accountAddress_not_in: $excludedAddresses");
  });

  it("widens the crosschain payload selection only for requested includes", () => {
    const bare = apiV3Document("crosschainMessages", { include: {} });
    expect(bare).not.toContain("crosschainMessages {");
    const full = apiV3Document("crosschainMessages", {
      include: { innerMessages: true, pool: true },
    });
    expect(full).toContain("pool { id name }");
    expect(full).toContain("crosschainMessages {");
  });

  it("never attaches another pool's message to a public-api payload", async () => {
    const message = (id: string, poolId: string | null) => ({
      id,
      index: 0,
      poolId,
      status: "EXECUTED",
    });
    const exec = vi.fn().mockResolvedValue({
      crosschainPayloads: {
        totalCount: 1,
        pageInfo: {},
        nodes: [
          {
            id: "0xp1",
            index: 0,
            poolId: "281474976710657",
            status: "COMPLETED",
            crosschainMessages: {
              nodes: [
                message("0xown", "281474976710657"),
                message("0xother", "281474976710658"),
                message("0xglobal", null),
              ],
            },
          },
        ],
      },
    });

    const page = (await PUBLIC_API_RESOLVERS.crosschainMessages!(
      exec,
      { filter: {}, include: { innerMessages: true }, limit: 10 } as any,
      { entry: "crosschainMessages", dimensionCap: 1000 },
    )) as any;

    expect(
      page.items[0].crosschainMessages.items.map((m: any) => m.id),
    ).toEqual(["0xown"]);
  });

  it("pages a pool's cross-chain messages newest first on the public API", async () => {
    const exec = vi.fn().mockResolvedValue({
      crosschainPayloads: { totalCount: 0, pageInfo: {}, nodes: [] },
    });

    await PUBLIC_API_RESOLVERS.crosschainMessages!(
      exec,
      { filter: { poolId: "1" }, include: {}, limit: 10 } as any,
      { entry: "crosschainMessages", dimensionCap: 1000 },
    );

    expect(exec.mock.calls[0]![0] as string).toContain(
      "orderBy: [CREATED_AT_DESC, PRIMARY_KEY_DESC]",
    );
  });

  it("selects createdAtBlock on both on/off-ramp manager documents", async () => {
    expect(apiV3Document("onOffRampManagers", {})).toContain("createdAtBlock");

    const exec = vi.fn().mockResolvedValue({
      onOffRampManagers: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [{ address: "0xabc", createdAtBlock: 7 }],
      },
    });
    await PUBLIC_API_RESOLVERS.onOffRampManagers!(
      exec,
      { tokenId: "0x01", centrifugeId: "1" },
      { entry: "onOffRampManagers", dimensionCap: 1000 },
    );
    expect(exec.mock.calls[0]![0]).toContain("createdAtBlock");
  });

  it("unwraps the api-v3 envelope into the catalogue's result shape", async () => {
    const execute = vi.fn().mockResolvedValue({
      blockchains: {
        items: [{ chainId: "1", centrifugeId: "1", name: "ethereum" }],
      },
    });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    const result = await query("blockchains", {});
    expect(result).toEqual([
      { chainId: "1", centrifugeId: "1", name: "ethereum" },
    ]);
  });

  it("maps catalogue params onto the historical variable names", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ assetRegistrations: { items: [] } });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await query("assetRegistrations", { centrifugeId: "2" });
    expect(execute.mock.calls[0]![1]).toEqual({ hubCentId: "2" });
  });

  it("validates params before touching the transport", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await expect(
      query("assetRegistrations", { centrifugeId: "not-a-number" }),
    ).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("public-api adapter", () => {
  it("has a resolver for exactly the entries the capability table calls servable", () => {
    for (const name of entryNames) {
      const hasResolver = Boolean(PUBLIC_API_RESOLVERS[name]);
      expect(hasResolver, `${name} resolver vs capability table`).toBe(
        isPublicApiSupported(name),
      );
    }
  });

  it("serves every catalogue entry: nothing is blocked any more", () => {
    expect(blockedEntries()).toEqual([]);
  });

  it("names the capability and the interim workaround on a typed refusal", () => {
    const error = new UnsupportedQueryError("example", {
      support: "blocked",
      reason: "no table",
      missing: ["table"],
      blockedBy: ["example { … }"],
    });
    expect(error.entry).toBe("example");
    expect(error.missing).toContain("table");
    expect(error.message).toContain("example");
    expect(error.message).toContain("graphqlTarget: 'api-v3'");
    expect(error.message).toContain("default");
  });

  it("pools carries the projected protocol version and migration status", async () => {
    const execute = vi.fn().mockResolvedValue({
      pools: {
        nodes: [
          { id: "281474976710657", protocolVersion: "3.2", status: "live" },
          {
            id: "281474976710658",
            protocolVersion: "3.3",
            status: "migrating",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    expect(await query("pools", {})).toEqual([
      {
        id: "281474976710657",
        protocolVersion: "3.2",
        migrationStatus: "live",
      },
      {
        id: "281474976710658",
        protocolVersion: "3.3",
        migrationStatus: "migrating",
      },
    ]);
    expect(execute.mock.calls[0]![0]).toContain("protocolVersion status");
  });

  it("pools on api-v3 carries no version: both fields are null", async () => {
    const execute = vi.fn().mockResolvedValue({
      pools: { items: [{ id: "281474976710657", blockchain: { id: "1" } }] },
    });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    expect(await query("pools", {})).toEqual([
      { id: "281474976710657", protocolVersion: null, migrationStatus: null },
    ]);
  });

  it("deployments serves one row per (chain, registryVersion) as protocolVersion", async () => {
    const execute = vi.fn().mockResolvedValue({
      deployments: {
        nodes: [
          { centrifugeId: "1", chainId: 11155111, registryVersion: "3.2" },
          { centrifugeId: "1", chainId: 11155111, registryVersion: "3.3" },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    expect(await query("deployments", {})).toEqual([
      { centrifugeId: "1", chainId: "11155111", protocolVersion: "3.2" },
      { centrifugeId: "1", chainId: "11155111", protocolVersion: "3.3" },
    ]);
  });

  it("uses condition/nodes (never the absent filter argument)", async () => {
    const execute = vi.fn().mockResolvedValue({
      poolManagers: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("poolManagers", { poolId: "1" });
    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain("condition:");
    expect(document).toContain("nodes");
    expect(document).not.toContain("filter:");
    expect(document).not.toContain("items");
  });

  it("poolManagersByAddress reads one address's rows across every pool by its lowercase address", async () => {
    const execute = vi.fn().mockResolvedValue({
      poolManagers: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            isHubManager: true,
            isBalancesheetManager: false,
            crosschainInProgress: "CAN_NOT_MANAGE",
            address: "0x00000000000000000000000000000000000000aa",
            centrifugeId: "1",
            poolId: "281474976710657",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const rows = await query("poolManagersByAddress", {
      address: "0x00000000000000000000000000000000000000AA",
    });
    const [document, variables] = execute.mock.calls[0]!;
    expect(document).toContain("condition: { address: $address }");
    expect(document).not.toContain("poolId: $poolId");
    expect(variables).toMatchObject({
      address: "0x00000000000000000000000000000000000000aa",
    });
    expect(rows).toEqual([
      expect.objectContaining({
        poolId: "281474976710657",
        crosschainInProgress: "CanNotManage",
      }),
    ]);
  });

  it("poolManagersByAddress refuses anything but a 20-byte address", () => {
    for (const bad of [
      "",
      "0x12",
      "0xzz00000000000000000000000000000000000000",
    ]) {
      expect(
        sdkCatalogue.poolManagersByAddress.params.safeParse({ address: bad })
          .success,
        `accepted ${JSON.stringify(bad)}`,
      ).toBe(false);
    }
  });

  it("investorTransactions builds filter/orderBy (never condition), and only when given", async () => {
    const execute = vi.fn().mockResolvedValue({
      investorTransactions: { nodes: [], totalCount: 0 },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("investorTransactions", {
      account: "0xa4a7bb3831958463b3fe3e27a6a160f764341953",
      poolId: "1",
      tokenId: "0x00010000000000010001000000000001",
      type: "SYNC_DEPOSIT",
      createdAtAfter: "2026-01-01T00:00:00Z",
      createdAtBefore: "2026-12-31T00:00:00Z",
      limit: 50,
      offset: 0,
    });
    const [document, variables] = execute.mock.calls[0]!;
    expect(document as string).toContain("filter:");
    expect(document as string).toContain("orderBy: [CREATED_AT_DESC]");
    expect(document as string).not.toContain("condition:");
    const filter = (variables as any).filter;
    expect(filter.account).toEqual({
      equalTo: "0xa4a7bb3831958463b3fe3e27a6a160f764341953",
    });
    expect(filter.poolId).toEqual({ equalTo: "1" });
    expect(filter.tokenId).toEqual({
      equalTo: "0x00010000000000010001000000000001",
    });
    expect(filter.type).toEqual({ equalTo: "SYNC_DEPOSIT" });
    expect(filter.createdAt).toEqual({
      greaterThan: "2026-01-01T00:00:00Z",
      lessThan: "2026-12-31T00:00:00Z",
    });

    // The optional predicates are absent, not present-as-undefined, when the
    // caller does not supply them — an `undefined`-valued key would still
    // serialise into the request body as a JSON `null` filter.
    execute.mockClear();
    await query("investorTransactions", {
      account: "0xa4a7bb3831958463b3fe3e27a6a160f764341953",
      poolId: "1",
      limit: 50,
      offset: 0,
    });
    const bareFilter = (execute.mock.calls[0]![1] as any).filter;
    expect(Object.keys(bareFilter).sort()).toEqual(["account", "poolId"]);
  });

  it("tokenTransactions reads every holder of a share class in one request, with the types as one server-side in", async () => {
    const execute = vi.fn().mockResolvedValue({
      investorTransactions: {
        nodes: [
          {
            type: "TRANSFER_OUT",
            account: "0x51fc000000000000000000000000000000c44c",
            fromAccount: "0x51fc000000000000000000000000000000c44c",
            toAccount: null,
            fromCentrifugeId: 1,
            toCentrifugeId: 1,
            holderKind: "INVESTOR",
            centrifugeId: 1,
            epochIndex: null,
            tokenAmount: "22727272727272727272",
            tokenPrice: null,
            currencyAmount: null,
            createdAt: "2026-12-01T10:00:00Z",
            createdAtTxHash: "0xa910",
            createdAtLogIndex: 106,
            token: { name: "Token", symbol: "TKN", decimals: 18 },
            currencyAsset: null,
          },
        ],
        totalCount: 1,
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const page = await query("tokenTransactions", {
      poolId: "1",
      tokenId: "0x00010000000000010001000000000001",
      types: ["TRANSFER_IN", "TRANSFER_OUT"],
      limit: 50,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const [document, variables] = execute.mock.calls[0]!;
    expect(document as string).toContain(
      "orderBy: [CREATED_AT_DESC, PRIMARY_KEY_DESC]",
    );
    expect((variables as any).filter).toEqual({
      poolId: { equalTo: "1" },
      tokenId: { equalTo: "0x00010000000000010001000000000001" },
      type: { in: ["TRANSFER_IN", "TRANSFER_OUT"] },
    });
    expect(page).toEqual({
      items: [
        {
          type: "TRANSFER_OUT",
          account: "0x51fc000000000000000000000000000000c44c",
          fromAccount: "0x51fc000000000000000000000000000000c44c",
          toAccount: null,
          fromCentrifugeId: "1",
          toCentrifugeId: "1",
          holderKind: "INVESTOR",
          centrifugeId: "1",
          epochIndex: null,
          tokenAmount: "22727272727272727272",
          tokenPrice: null,
          currencyAmount: null,
          currencyAsset: null,
          token: { name: "Token", symbol: "TKN", decimals: "18" },
          txHash: "0xa910",
          logIndex: 106,
          createdAt: "2026-12-01T10:00:00Z",
        },
      ],
      totalCount: 1,
    });
  });

  it("tokenTransactions leaves the type out of the filter when no types are given, and refuses an empty list", async () => {
    const execute = vi.fn().mockResolvedValue({
      investorTransactions: { nodes: [], totalCount: 0 },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("tokenTransactions", {
      poolId: "1",
      tokenId: "0x00010000000000010001000000000001",
    });
    expect(
      Object.keys((execute.mock.calls[0]![1] as any).filter).sort(),
    ).toEqual(["poolId", "tokenId"]);
    await expect(
      query("tokenTransactions", {
        poolId: "1",
        tokenId: "0x00010000000000010001000000000001",
        types: [],
      }),
    ).rejects.toThrow();
  });

  it("tokenTransactions is refused on api-v3, which has no sender, receiver or holder kind", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await expect(
      query("tokenTransactions", {
        poolId: "1",
        tokenId: "0x00010000000000010001000000000001",
      }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("investorTransactions' createdAt range is refused on api-v3 rather than silently dropped", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await expect(
      query("investorTransactions", {
        account: "0xa4a7bb3831958463b3fe3e27a6a160f764341953",
        poolId: "1",
        createdAtAfter: "2026-01-01T00:00:00Z",
        limit: 10,
        offset: 0,
      }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("sharePricesReport reads one page at offset on public-api, bounded inclusively by from and to", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ tokenInstanceSnapshots: { nodes: [] } });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("sharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      offset: 1000,
      from: "2025-08-01T00:00:00.000Z",
      to: "2025-08-31T00:00:00.000Z",
    });
    const document = execute.mock.calls[0]![0] as string;
    const variables = execute.mock.calls[0]![1] as any;
    expect(document).toContain("offset: $offset");
    // Every network of a day shares one timestamp: without the key as a
    // tiebreak, consecutive pages could repeat one row and skip another.
    expect(document).toContain("orderBy: [TIMESTAMP_DESC, PRIMARY_KEY_ASC]");
    expect(variables).toEqual({
      filter: {
        tokenId: { in: ["0x00010000000000010001000000000001"] },
        timestamp: {
          greaterThanOrEqualTo: "2025-08-01T00:00:00.000Z",
          lessThanOrEqualTo: "2025-08-31T00:00:00.000Z",
        },
      },
      first: 1000,
      offset: 1000,
    });

    execute.mockClear();
    await query("sharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
    });
    expect(execute.mock.calls[0]![1]).toEqual({
      filter: { tokenId: { in: ["0x00010000000000010001000000000001"] } },
      first: 1000,
      offset: 0,
    });
  });

  it.each(["public-api", "api-v3"] as const)(
    "sharePricesReport refuses a from after to on %s, as the REST endpoint does",
    async (target) => {
      const execute = vi.fn();
      const query = createGraphqlQueries({ execute, target });
      await expect(
        query("sharePricesReport", {
          tokenIds: ["0x00010000000000010001000000000001"],
          from: "2025-09-01T00:00:00.000Z",
          to: "2025-08-31T00:00:00.000Z",
        }),
      ).rejects.toThrow(/from must not be after to/);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("sharePricesReport pages on api-v3 and refuses from/to there", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ tokenInstanceSnapshots: { items: [] } });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await query("sharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      offset: 1000,
    });
    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain("limit: $limit");
    expect(document).toContain("offset: $offset");
    expect(execute.mock.calls[0]![1]).toEqual({
      filter: {
        tokenId_in: ["0x00010000000000010001000000000001"],
        trigger_ends_with: "NewPeriod",
      },
      limit: 1000,
      offset: 1000,
    });

    execute.mockClear();
    await expect(
      query("sharePricesReport", {
        tokenIds: ["0x00010000000000010001000000000001"],
        to: "2025-08-31T00:00:00.000Z",
      }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("hubSharePricesReport keeps api-v3's NewPeriod predicate and refuses from/to there", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ tokenSnapshots: { items: [] } });
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await query("hubSharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
    });
    const document = execute.mock.calls[0]![0] as string;
    const variables = execute.mock.calls[0]![1] as any;
    expect(document).toContain("tokenSnapshots(");
    expect(document).not.toContain("tokenInstanceSnapshots");
    expect(variables.filter).toEqual({
      id_in: ["0x00010000000000010001000000000001"],
      trigger_ends_with: "NewPeriod",
    });
    expect(document).toContain("limit: $limit");
    expect(variables.limit).toBe(1000);

    execute.mockClear();
    await query("hubSharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      limit: 7,
    });
    expect((execute.mock.calls[0]![1] as any).limit).toBe(7);

    execute.mockClear();
    await expect(
      query("hubSharePricesReport", {
        tokenIds: ["0x00010000000000010001000000000001"],
        from: "2026-01-01T00:00:00Z",
      }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("hubSharePricesReport keeps only the day-boundary rows on public-api and counts limit against them", async () => {
    const period = (timestamp: string) => ({
      id: "0x00010000000000010001000000000001",
      timestamp,
      tokenPrice: "1",
      totalIssuance: "1",
      trigger: "snapshot:DailySnapshotTrigger",
    });
    const intraday = (timestamp: string) => ({
      ...period(timestamp),
      trigger: "shareClassManager:UpdatePricePoolPerShare",
    });
    const pages = [
      [
        intraday("2026-05-06T11:00:00.000000+00:00"),
        period("2026-05-06T00:00:00.000000+00:00"),
        intraday("2026-05-05T09:00:00.000000+00:00"),
      ],
      [
        period("2026-05-05T00:00:00.000000+00:00"),
        period("2026-05-04T00:00:00.000000+00:00"),
        period("2026-05-03T00:00:00.000000+00:00"),
      ],
    ];
    const execute = vi.fn(async (_document: string, variables: any) => ({
      tokenSnapshots: {
        totalCount: 6,
        nodes: pages[variables.offset / 3] ?? [],
      },
    }));
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 3,
    });

    const result = (await query("hubSharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      limit: 3,
    })) as any;

    expect(result.tokenSnapshots.items.map((r: any) => r.timestamp)).toEqual([
      "2026-05-06T00:00:00.000000+00:00",
      "2026-05-05T00:00:00.000000+00:00",
      "2026-05-04T00:00:00.000000+00:00",
    ]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect((execute.mock.calls[0]![1] as any).first).toBe(3);
    expect((execute.mock.calls[1]![1] as any).offset).toBe(3);
  });

  it("hubSharePricesReport reads hub tokenSnapshots on public-api with an optional bounded filter", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ tokenSnapshots: { nodes: [] } });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("hubSharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      from: "2026-01-01T00:00:00Z",
      to: "2026-12-31T00:00:00Z",
    });
    const document = execute.mock.calls[0]![0] as string;
    const variables = execute.mock.calls[0]![1] as any;
    expect(document).toContain("tokenSnapshots(");
    expect(document).toContain("trigger");
    expect(variables.filter).toEqual({
      id: { in: ["0x00010000000000010001000000000001"] },
      timestamp: {
        greaterThanOrEqualTo: "2026-01-01T00:00:00Z",
        lessThanOrEqualTo: "2026-12-31T00:00:00Z",
      },
    });

    execute.mockClear();
    await query("hubSharePricesReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
    });
    expect((execute.mock.calls[0]![1] as any).filter).toEqual({
      id: { in: ["0x00010000000000010001000000000001"] },
    });
  });

  it("shareYieldsReport's from/to is refused on api-v3 rather than silently dropped", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });
    await expect(
      query("shareYieldsReport", {
        tokenIds: ["0x00010000000000010001000000000001"],
        yieldFields: ["yieldTtm"],
        from: "2026-01-01T00:00:00Z",
      }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("shareYieldsReport builds a bounded filter only when from/to are given", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ tokenSnapshots: { nodes: [] } });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await query("shareYieldsReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      yieldFields: ["yieldTtm"],
      from: "2026-01-01T00:00:00Z",
      to: "2026-12-31T00:00:00Z",
    });
    const filter = (execute.mock.calls[0]![1] as any).filter;
    expect(filter.timestamp).toEqual({
      greaterThanOrEqualTo: "2026-01-01T00:00:00Z",
      lessThanOrEqualTo: "2026-12-31T00:00:00Z",
    });

    execute.mockClear();
    await query("shareYieldsReport", {
      tokenIds: ["0x00010000000000010001000000000001"],
      yieldFields: ["yieldTtm"],
    });
    expect((execute.mock.calls[0]![1] as any).filter.timestamp).toBeUndefined();
  });

  it("un-mangles PostGraphile's constant-cased vault_status", async () => {
    // PostGraphile v4 renames enum VALUES to constant case, so
    // `chain_v1.vault_status` would reach callers as `LINKED`/`UNLINKED`. The
    // SDK compares against the literals `'Linked'` and `'Unlinked'` —
    // `ShareClass.vaults()` for `includeUnlinked`, `pendingAmounts()` for
    // which vaults count — so neither would ever match on this target, the
    // SDK's DEFAULT. api-v3 and the backend endpoint both serve the mixed-case
    // labels, so this is the spelling all three transports agree on.
    const execute = vi.fn().mockResolvedValue({
      vaults: {
        nodes: [
          {
            id: "0xaaa",
            poolId: "1",
            assetAddress: "0xbbb",
            status: "LINKED",
            assetId: "42",
            centrifugeId: "1",
          },
          {
            id: "0xccc",
            poolId: "1",
            assetAddress: "0xddd",
            status: "UNLINK_IN_PROGRESS",
            assetId: null,
            centrifugeId: "2",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("allVaults", {
      tokenId: `0x${"11".repeat(16)}`,
    })) as any[];

    expect(rows.map((row) => row.status)).toEqual([
      "Linked",
      "UnlinkInProgress",
    ]);
    // The derivation the REST route mirrors: `asset` comes from the vault
    // row's own `assetId` column, and a null one stays null.
    expect(rows.map((row) => row.asset)).toEqual([{ id: "42" }, null]);
  });

  it("refuses an unrecognised vault_status rather than passing it through", async () => {
    // The closed half. Passing an unknown label through is exactly the bug
    // above, so a new enum member has to be mapped rather than silently
    // reaching a caller who compares it against a literal. Without this case a
    // mapping that fell back to the raw value would pass the case above.
    const execute = vi.fn().mockResolvedValue({
      vaults: {
        nodes: [
          {
            id: "0xaaa",
            poolId: "1",
            assetAddress: "0xbbb",
            status: "RELINK_PENDING",
            assetId: "42",
            centrifugeId: "1",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await expect(
      query("allVaults", { tokenId: `0x${"11".repeat(16)}` }),
    ).rejects.toThrow(/RELINK_PENDING/);
  });

  it("reads the asset relation through the blockchain in one request", async () => {
    const execute = vi.fn().mockResolvedValue({
      blockchains: {
        nodes: [
          {
            assetRegistrations: {
              nodes: [
                {
                  assetId: "42",
                  centrifugeId: "1",
                  asset: {
                    centrifugeId: "1",
                    address: "0xaaa",
                    name: "USD Coin",
                    symbol: "USDC",
                    decimals: 6,
                    assetTokenId: null,
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const result = (await query("assetRegistrations", {
      centrifugeId: "1",
    })) as any[];
    expect(result).toEqual([
      {
        assetId: "42",
        asset: {
          centrifugeId: "1",
          address: "0xaaa",
          name: "USD Coin",
          symbol: "USDC",
          decimals: 6,
          assetTokenId: null,
        },
      },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("recovers a dropped relation from the row's own column where one exists", async () => {
    // api-v3 read `blockchain { centrifugeId }`; `token_instance` carries the
    // column itself, so no join is needed and the result shape is unchanged.
    const execute = vi.fn().mockResolvedValue({
      token: {
        tokenInstances: {
          nodes: [
            {
              totalIssuance: "1",
              tokenPrice: "2",
              address: "0xbbb",
              centrifugeId: "1",
            },
          ],
        },
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const result = (await query("tokenInstances", {
      tokenId: `0x${"1".repeat(32)}`,
    })) as any[];
    expect(result[0].centrifugeId).toBe("1");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("picks the epoch client-side over the share class's revoked orders", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        redeemOrders: {
          totalCount: 3,
          nodes: [
            { account: "0x1", assetId: "7", index: 2, claimedAt: null },
            { account: "0x2", assetId: "8", index: 2, claimedAt: null },
            { account: "0x3", assetId: "7", index: 3, claimedAt: null },
          ],
        },
      })
      .mockResolvedValueOnce({ assets: { nodes: [] } })
      .mockResolvedValueOnce({ tokens: { nodes: [] } });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const result = (await query("redeemOrdersByEpoch", {
      tokenId: `0x${"1".repeat(32)}`,
      assetId: "7",
      index: 2,
    })) as any[];
    expect(result).toHaveLength(1);
    expect(result[0].account).toBe("0x1");
    expect(execute).toHaveBeenCalledTimes(3);
  });

  describe("the policy and authorization reads", () => {
    const POOL_ID = "281474976710657";
    const eventNode = (overrides: Record<string, unknown> = {}) => ({
      centrifugeId: 1,
      poolId: POOL_ID,
      eventKind: "HUB_REGISTRY_AUTHORIZATION_SCHEDULED",
      sourceAddress: "0x1111111111111111111111111111111111111111",
      targetCentrifugeId: null,
      policy: null,
      caller: "0x3333333333333333333333333333333333333333",
      authId: `0x${"a1".repeat(32)}`,
      calldata: "0x095ea7b3",
      validAfter: "281474976710655",
      createdAt: "2026-11-01T10:00:00.000000+00:00",
      createdAtBlock: 100,
      createdAtTxHash: `0x${"b1".repeat(32)}`,
      createdAtLogIndex: 3,
      ...overrides,
    });
    const policyNode = (overrides: Record<string, unknown> = {}) => ({
      centrifugeId: "1",
      poolId: POOL_ID,
      policy: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      delay: "86400",
      expiry: "604800",
      escalation: "172800",
      maxAbsolutePriceDelta: "0",
      thresholdPerSecond: "0",
      maxBrmPriceDeviation: "340282366920938463463374607431768211455",
      isRestrictionUpdateInstant: false,
      onchainAccounting: true,
      createdAt: "2026-11-01T10:00:00.000000+00:00",
      createdAtBlock: 10,
      createdAtTxHash: `0x${"c1".repeat(32)}`,
      createdAtLogIndex: 0,
      ...overrides,
    });

    it("poolAuthorizationEvents follows the cursor until the last page, past the page size", async () => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce({
          poolAuthorizationEvents: {
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
            nodes: [
              eventNode({ createdAtLogIndex: 1 }),
              eventNode({ createdAtLogIndex: 2 }),
            ],
          },
        })
        .mockResolvedValueOnce({
          poolAuthorizationEvents: {
            pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
            nodes: [eventNode({ createdAtLogIndex: 3 })],
          },
        });
      const query = createGraphqlQueries({
        execute,
        target: "public-api",
        dimensionCap: 2,
      });

      const rows = (await query("poolAuthorizationEvents", {
        poolId: POOL_ID,
      })) as any[];

      expect(rows.map((row) => row.createdAtLogIndex)).toEqual([1, 2, 3]);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[0]![1]).toEqual({
        poolId: POOL_ID,
        first: 2,
        after: null,
      });
      expect(execute.mock.calls[1]![1]).toEqual({
        poolId: POOL_ID,
        first: 2,
        after: "cursor-1",
      });
    });

    for (const name of ["poolAuthorizationEvents", "hubPolicies"] as const) {
      it(`${name} filters on the pool and orders by primary key, so paging is stable`, async () => {
        const execute = vi.fn().mockResolvedValue({
          [name]: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
        });
        const query = createGraphqlQueries({ execute, target: "public-api" });

        await query(name, { poolId: POOL_ID });

        const document = execute.mock.calls[0]![0] as string;
        expect(document).toContain("filter: { poolId: { equalTo: $poolId } }");
        expect(document).toContain("orderBy: PRIMARY_KEY_ASC");
        expect(document).toContain("$poolId: BigFloat!");
      });
    }

    it("poolAuthorizationEvents returns the row as the table has it, nulls staying null", async () => {
      const execute = vi.fn().mockResolvedValue({
        poolAuthorizationEvents: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            eventNode(),
            eventNode({
              eventKind: "HUB_REGISTRY_AUTHORIZATION_CANCELED",
              caller: null,
              calldata: null,
              validAfter: null,
              policy: null,
              targetCentrifugeId: null,
            }),
          ],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = (await query("poolAuthorizationEvents", {
        poolId: POOL_ID,
      })) as any[];

      expect(rows[0]).toEqual({
        centrifugeId: "1",
        poolId: POOL_ID,
        eventKind: "HUB_REGISTRY_AUTHORIZATION_SCHEDULED",
        sourceAddress: "0x1111111111111111111111111111111111111111",
        targetCentrifugeId: null,
        policy: null,
        caller: "0x3333333333333333333333333333333333333333",
        authId: `0x${"a1".repeat(32)}`,
        calldata: "0x095ea7b3",
        validAfter: "281474976710655",
        createdAt: "2026-11-01T10:00:00.000000+00:00",
        createdAtBlock: 100,
        createdAtTxHash: `0x${"b1".repeat(32)}`,
        createdAtLogIndex: 3,
      });
      expect(rows[1]).toMatchObject({
        caller: null,
        calldata: null,
        validAfter: null,
        policy: null,
      });
    });

    const TOKEN_ID = "0x00010000000000010001000000000001";
    const callNode = (overrides: Record<string, unknown> = {}) => ({
      messageId: `0x${"c1".repeat(32)}`,
      messageIndex: 0,
      poolId: POOL_ID,
      centrifugeId: "2",
      targetAddress: "0xe587b9dc2659d8742447044d964ea3ae72f4a9ad",
      decodedPayload: JSON.stringify({
        kind: "Issue",
        scId: TOKEN_ID,
        account: "0x1111111111111111111111111111111111111111",
        shares: "7",
      }),
      tokenId: TOKEN_ID,
      account: "0x1111111111111111111111111111111111111111",
      shares: "7",
      createdAt: "2026-11-01T10:00:00.000000+00:00",
      createdAtTxHash: `0x${"d1".repeat(32)}`,
      crosschainMessage: { status: "AWAITING_BATCH_DELIVERY" },
      ...overrides,
    });

    it("shareManagerCalls filters on the share class and the ShareManager kind, and pages past one page", async () => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce({
          managerCalls: {
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
            nodes: [
              callNode({ messageIndex: 1 }),
              callNode({ messageIndex: 0 }),
            ],
          },
        })
        .mockResolvedValueOnce({
          managerCalls: {
            pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
            nodes: [
              callNode({
                createdAt: "2026-10-31T10:00:00.000000+00:00",
                messageIndex: 5,
              }),
            ],
          },
        });
      const query = createGraphqlQueries({
        execute,
        target: "public-api",
        dimensionCap: 2,
      });

      const rows = (await query("shareManagerCalls", {
        tokenId: TOKEN_ID,
      })) as any[];

      const document = execute.mock.calls[0]![0] as string;
      expect(document).toContain(
        'filter: { tokenId: { equalTo: $tokenId }, targetKind: { equalTo: "shareManager" } }',
      );
      expect(document).toContain("orderBy: PRIMARY_KEY_ASC");
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[1]![1]).toEqual({
        tokenId: TOKEN_ID,
        first: 2,
        after: "cursor-1",
      });
      expect(
        rows.map((row) => [row.createdAt.slice(0, 10), row.messageIndex]),
      ).toEqual([
        ["2026-10-31", 5],
        ["2026-11-01", 0],
        ["2026-11-01", 1],
      ]);
    });

    it("shareManagerCalls maps the kind and the message status to the SDK's labels", async () => {
      const execute = vi.fn().mockResolvedValue({
        managerCalls: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            callNode(),
            callNode({
              decodedPayload: JSON.stringify({ kind: "Revoke" }),
              crosschainMessage: { status: "EXECUTED" },
              shares: 3,
            }),
          ],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = (await query("shareManagerCalls", {
        tokenId: TOKEN_ID,
      })) as any[];

      expect(rows[0]).toEqual({
        messageId: `0x${"c1".repeat(32)}`,
        messageIndex: 0,
        poolId: POOL_ID,
        centrifugeId: "2",
        targetAddress: "0xe587b9dc2659d8742447044d964ea3ae72f4a9ad",
        kind: "Issue",
        scId: TOKEN_ID,
        account: "0x1111111111111111111111111111111111111111",
        shares: "7",
        createdAt: "2026-11-01T10:00:00.000000+00:00",
        createdAtTxHash: `0x${"d1".repeat(32)}`,
        status: "AwaitingBatchDelivery",
      });
      expect(rows[1]).toMatchObject({
        kind: "Revoke",
        status: "Executed",
        shares: "3",
      });
    });

    it("shareManagerCalls refuses a kind it does not know rather than passing it through", async () => {
      const execute = vi.fn().mockResolvedValue({
        managerCalls: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            callNode({ decodedPayload: JSON.stringify({ kind: "Burn" }) }),
          ],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      await expect(
        query("shareManagerCalls", { tokenId: TOKEN_ID }),
      ).rejects.toThrow('share manager call kind "Burn"');
    });

    it("poolRoles pages the pool's rows and reads the token hooks and the managers beside it", async () => {
      const managers: unknown[] = [];
      const execute = vi.fn(async (document: string) =>
        document.includes("poolManagers(")
          ? {
              poolManagers: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: managers,
              },
            }
          : document.includes("poolRoles(")
            ? {
                poolRoles: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      centrifugeId: 3,
                      role: "HOOK_MANAGER",
                      sourceAddress: "0xaa",
                      tokenId: "0xT",
                      address: "0xbb",
                      holderCentrifugeId: "",
                      isEnabled: false,
                      updatedAt: "2026-12-01T10:00:00+00:00",
                    },
                    {
                      centrifugeId: "3",
                      role: "FEEDER",
                      sourceAddress: "0xcc",
                      tokenId: "",
                      address: "0xdd",
                      holderCentrifugeId: 1,
                      isEnabled: true,
                      updatedAt: "2026-12-01T10:00:00+00:00",
                    },
                  ],
                },
              }
            : {
                tokens: {
                  nodes: [
                    {
                      id: "0xt",
                      tokenInstances: {
                        nodes: [
                          { centrifugeId: "1", transferHook: { hook: "0xEE" } },
                          { centrifugeId: 3, transferHook: { hook: "0xAA" } },
                        ],
                      },
                    },
                  ],
                },
              },
      );
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = await query("poolRoles", { poolId: POOL_ID });

      expect(execute).toHaveBeenCalledTimes(3);
      const roles = execute.mock.calls.find(([document]) =>
        document.includes("poolRoles("),
      )!;
      expect(roles[0]).toContain("filter: { poolId: { equalTo: $poolId } }");
      expect(roles[0]).toContain("orderBy: PRIMARY_KEY_ASC");
      expect(rows).toEqual([
        {
          centrifugeId: "3",
          role: "HOOK_MANAGER",
          sourceAddress: "0xaa",
          tokenId: "0xT",
          holder: "0xbb",
          holderCentrifugeId: null,
          isEnabled: false,
          currentHook: "0xaa",
          sourceIsHubManager: null,
          updatedAt: "2026-12-01T10:00:00+00:00",
        },
        {
          centrifugeId: "3",
          role: "FEEDER",
          sourceAddress: "0xcc",
          tokenId: null,
          holder: "0xdd",
          holderCentrifugeId: "1",
          isEnabled: true,
          currentHook: null,
          sourceIsHubManager: null,
          updatedAt: "2026-12-01T10:00:00+00:00",
        },
      ]);
    });

    it("poolRoles says whether each sentinel's Supervisor is a hub manager of the pool on its chain", async () => {
      const sentinel = (sourceAddress: string, centrifugeId: string) => ({
        centrifugeId,
        role: "SENTINEL",
        sourceAddress,
        tokenId: "",
        address: "0x5e",
        holderCentrifugeId: "",
        isEnabled: true,
        updatedAt: "2026-12-01T10:00:00+00:00",
      });
      const managers = [
        { address: "0xab", centrifugeId: 1, isHubManager: true },
        { address: "0xcd", centrifugeId: "1", isHubManager: false },
      ];
      const execute = vi.fn(async (document: string) =>
        document.includes("poolManagers(")
          ? {
              poolManagers: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: managers,
              },
            }
          : document.includes("poolRoles(")
            ? {
                poolRoles: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    sentinel("0xAB", "1"),
                    sentinel("0xab", "2"),
                    sentinel("0xcd", "1"),
                    { ...sentinel("0xab", "1"), role: "REQUEST_MANAGER" },
                  ],
                },
              }
            : { tokens: { nodes: [] } },
      );
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = (await query("poolRoles", {
        poolId: POOL_ID,
      })) as PoolRoleRow[];

      expect(rows.map((row) => [row.role, row.sourceIsHubManager])).toEqual([
        ["SENTINEL", true],
        ["SENTINEL", false],
        ["SENTINEL", false],
        ["REQUEST_MANAGER", null],
      ]);
    });

    it("poolAuthorizationSenders reads the senders in a query of its own, null where the indexer has none", async () => {
      const execute = vi.fn(async (_document: string) => ({
        poolAuthorizationEvents: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              centrifugeId: 1,
              eventKind: "HUB_REGISTRY_AUTHORIZATION_CANCELED",
              caller: "0xaa",
              authId: "0xa1",
              txSender: "0xbb",
              txTo: null,
              createdAt: "2026-12-01T10:00:00+00:00",
              createdAtTxHash: "0xt1",
              createdAtLogIndex: "3",
            },
          ],
        },
      }));
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = await query("poolAuthorizationSenders", { poolId: POOL_ID });

      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]![0]).toContain("txSender txTo");
      expect(rows).toEqual([
        {
          centrifugeId: "1",
          eventKind: "HUB_REGISTRY_AUTHORIZATION_CANCELED",
          caller: "0xaa",
          authId: "0xa1",
          txSender: "0xbb",
          txTo: null,
          createdAt: "2026-12-01T10:00:00+00:00",
          createdAtTxHash: "0xt1",
          createdAtLogIndex: 3,
        },
      ]);
    });

    it("poolRoles leaves out a role kind this release does not know, so a new kind does not fail the read", async () => {
      const managers: unknown[] = [];
      const execute = vi.fn(async (document: string) =>
        document.includes("poolManagers(")
          ? {
              poolManagers: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: managers,
              },
            }
          : document.includes("poolRoles(")
            ? {
                poolRoles: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      centrifugeId: "1",
                      role: "ORACLE_MANAGER",
                      sourceAddress: "0xaa",
                      tokenId: "",
                      address: "0x1",
                      holderCentrifugeId: "",
                      isEnabled: true,
                      updatedAt: "2026-12-01T10:00:00+00:00",
                    },
                    {
                      centrifugeId: "1",
                      role: "BRIDGER",
                      sourceAddress: "0xaa",
                      tokenId: "",
                      address: "0x2",
                      holderCentrifugeId: "",
                      isEnabled: true,
                      updatedAt: "2026-12-01T10:00:00+00:00",
                    },
                  ],
                },
              }
            : { tokens: { nodes: [] } },
      );
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = (await query("poolRoles", {
        poolId: POOL_ID,
      })) as PoolRoleRow[];

      expect(rows.map((row) => row.role)).toEqual(["BRIDGER"]);
    });

    it("shareManagerCalls reads a decoded payload that arrives already parsed", async () => {
      const execute = vi.fn().mockResolvedValue({
        managerCalls: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [callNode({ decodedPayload: { kind: "Revoke" } })],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const rows = (await query("shareManagerCalls", {
        tokenId: TOKEN_ID,
      })) as any[];

      expect(rows[0].kind).toBe("Revoke");
    });

    it("shareManagerCalls says so when the decoded payload is not JSON", async () => {
      const execute = vi.fn().mockResolvedValue({
        managerCalls: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [callNode({ decodedPayload: "not json" })],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      await expect(
        query("shareManagerCalls", { tokenId: TOKEN_ID }),
      ).rejects.toThrow(
        'share manager call decodedPayload "not json", which is not JSON',
      );
    });

    it("refuses a page that reports another page but no new cursor, rather than looping", async () => {
      const stuck = {
        hubPolicies: {
          pageInfo: { hasNextPage: true, endCursor: "same" },
          nodes: [policyNode()],
        },
      };
      // A third read means the guard did not stop it; the mock then fails by message, not by running forever.
      const execute = vi
        .fn()
        .mockResolvedValueOnce(stuck)
        .mockResolvedValueOnce(stuck)
        .mockRejectedValue(new Error("read past the guard"));
      const query = createGraphqlQueries({ execute, target: "public-api" });

      await expect(query("hubPolicies", { poolId: POOL_ID })).rejects.toThrow(
        "no new cursor",
      );
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it("hubPolicies follows the cursor and keeps zero and false as the values they are", async () => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce({
          hubPolicies: {
            pageInfo: { hasNextPage: true, endCursor: "c" },
            nodes: [policyNode()],
          },
        })
        .mockResolvedValueOnce({
          hubPolicies: {
            pageInfo: { hasNextPage: false, endCursor: "d" },
            nodes: [
              policyNode({
                createdAtLogIndex: 1,
                createdAtTxHash: `0x${"c2".repeat(32)}`,
              }),
            ],
          },
        });
      const query = createGraphqlQueries({
        execute,
        target: "public-api",
        dimensionCap: 1,
      });

      const rows = (await query("hubPolicies", { poolId: POOL_ID })) as any[];

      expect(rows.map((row) => row.createdAtLogIndex)).toEqual([0, 1]);
      expect(rows.every((row) => !("nonce" in row))).toBe(true);
      expect(rows[0]).toMatchObject({
        maxAbsolutePriceDelta: "0",
        thresholdPerSecond: "0",
        isRestrictionUpdateInstant: false,
        maxBrmPriceDeviation: "340282366920938463463374607431768211455",
      });
      expect(execute.mock.calls[1]![1]).toEqual({
        poolId: POOL_ID,
        first: 1,
        after: "c",
      });
    });

    it("hubPolicies keeps an unpublished parameter null, never 0 or false", async () => {
      const unpublished = {
        policy: null,
        delay: null,
        expiry: null,
        escalation: null,
        maxAbsolutePriceDelta: null,
        thresholdPerSecond: null,
        maxBrmPriceDeviation: null,
        isRestrictionUpdateInstant: null,
        onchainAccounting: null,
      };
      const execute = vi.fn().mockResolvedValue({
        hubPolicies: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [policyNode(unpublished)],
        },
      });
      const query = createGraphqlQueries({ execute, target: "public-api" });

      const [row] = (await query("hubPolicies", { poolId: POOL_ID })) as any[];

      expect(row).toMatchObject(unpublished);
    });

    it("rejects a non-canonical pool id and an unknown key on both entries", () => {
      for (const name of ["poolAuthorizationEvents", "hubPolicies"] as const) {
        expect(
          sdkCatalogue[name].params.safeParse({ poolId: "007" }).success,
          name,
        ).toBe(false);
        expect(
          sdkCatalogue[name].params.safeParse({
            poolId: POOL_ID,
            centrifugeId: "1",
          }).success,
          name,
        ).toBe(false);
        expect(
          sdkCatalogue[name].params.safeParse({ poolId: POOL_ID }).success,
          name,
        ).toBe(true);
      }
    });

    it("refuses both on api-v3, which never had the tables", async () => {
      const execute = vi.fn();
      const query = createGraphqlQueries({ execute, target: "api-v3" });

      await expect(
        query("poolAuthorizationEvents", { poolId: POOL_ID }),
      ).rejects.toThrow("api-v3");
      await expect(query("hubPolicies", { poolId: POOL_ID })).rejects.toThrow(
        "api-v3",
      );
      expect(execute).not.toHaveBeenCalled();
    });
  });

  it("reads a per-share-class closed-order set past the page size instead of refusing it", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        investOrders: {
          totalCount: 3,
          nodes: [
            { account: "0x1", assetId: "7" },
            { account: "0x2", assetId: "7" },
          ],
        },
      })
      .mockResolvedValueOnce({
        investOrders: {
          totalCount: 3,
          nodes: [{ account: "0x3", assetId: "7" }],
        },
      })
      .mockResolvedValueOnce({ assets: { totalCount: 0, nodes: [] } })
      .mockResolvedValueOnce({ tokens: { totalCount: 0, nodes: [] } });
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 2,
    });
    const rows = (await query("closedInvestOrders", {
      tokenId: `0x${"1".repeat(32)}`,
    })) as any[];
    expect(rows.map((r) => r.account)).toEqual(["0x1", "0x2", "0x3"]);
    expect(execute.mock.calls[0]![1]).toMatchObject({ first: 2, offset: 0 });
    expect(execute.mock.calls[1]![1]).toMatchObject({ first: 2, offset: 2 });
  });

  const managerReads = [
    { name: "poolManagers", params: { poolId: "1" } },
    { name: "merkleProofManagers", params: { poolId: "1", centrifugeId: "2" } },
    {
      name: "onOffRampManagers",
      params: { tokenId: `0x${"1".repeat(32)}`, centrifugeId: "2" },
    },
  ] as const;

  for (const { name } of managerReads) {
    it(`${name} asks api-v3 for 1000 rows, not its small default page`, () => {
      const document = API_V3_DOCUMENTS[name];
      expect(document.kind).toBe("static");
      expect(document.kind === "static" && document.document).toMatch(
        new RegExp(`${name}\\([^)]*limit: 1000`),
      );
    });
  }

  for (const { name, params } of managerReads) {
    it(`${name} keeps the managers on the second page, so a manager past the page size is not dropped`, async () => {
      const execute = vi
        .fn()
        .mockResolvedValueOnce({
          [name]: {
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
            nodes: [{ address: "0x1" }, { address: "0x2" }],
          },
        })
        .mockResolvedValueOnce({
          [name]: {
            pageInfo: { hasNextPage: false, endCursor: "cursor-2" },
            nodes: [{ address: "0x3" }],
          },
        });
      const query = createGraphqlQueries({
        execute,
        target: "public-api",
        dimensionCap: 2,
      });

      const rows = (await query(name, params)) as any[];

      expect(rows.map((row) => row.address)).toEqual(["0x1", "0x2", "0x3"]);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[0]![1]).toMatchObject({
        first: 2,
        after: null,
      });
      expect(execute.mock.calls[1]![1]).toMatchObject({
        first: 2,
        after: "cursor-1",
      });
      const document = execute.mock.calls[0]![0] as string;
      expect(document).toContain("pageInfo { hasNextPage endCursor }");
      expect(document).toContain("orderBy: PRIMARY_KEY_ASC");
    });
  }

  it("excludes stub rows from BOTH manager collections", async () => {
    // Both documents carry `isStub: false`, as the `queries/sql` adapter does.
    // Without it on either one, public mode would return unresolved hub
    // INTENTS alongside deployed managers. The live sql-vs-public-api
    // comparison on a seeded stub row covers this too, but it is gated on a
    // reachable endpoint and the divergence is one a caller cannot see (a
    // stub's address looks like any other), so it is pinned here as well.
    //
    // Asserted on the DOCUMENT rather than on filtered output: the filtering
    // happens server-side, so a fake that returned two rows and expected one
    // would only be testing the fake.
    const execute = vi
      .fn()
      .mockResolvedValueOnce({
        merkleProofManagers: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
      })
      .mockResolvedValueOnce({
        onOffRampManagers: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [],
        },
      });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("merkleProofManagers", { poolId: "1", centrifugeId: "2" });
    await query("onOffRampManagers", {
      tokenId: `0x${"1".repeat(32)}`,
      centrifugeId: "2",
    });

    for (const call of execute.mock.calls) {
      expect(call[0] as string).toContain("isStub: false");
    }
  });

  it("carries an integer chainId through as a decimal string", async () => {
    const execute = vi.fn().mockResolvedValue({
      blockchains: {
        nodes: [
          {
            id: "chain-1",
            explorer: null,
            chainId: 1,
            centrifugeId: "1",
            icon: null,
            name: "ethereum",
            network: "mainnet",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    const result = (await query("blockchains", {})) as any[];
    expect(result).toEqual([
      {
        explorer: null,
        chainId: "1",
        centrifugeId: "1",
        icon: null,
        name: "ethereum",
        network: "mainnet",
      },
    ]);
  });

  it('refuses a row whose chainId is null, naming the row, instead of returning the string "null"', async () => {
    const execute = vi.fn().mockResolvedValue({
      blockchains: {
        nodes: [
          {
            id: "chain-2",
            explorer: null,
            chainId: null,
            centrifugeId: "2",
            icon: null,
            name: "unknown",
            network: "testnet",
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });
    await expect(query("blockchains", {})).rejects.toThrow(/chain-2/);
    await expect(query("blockchains", {})).rejects.toThrow(/"chainId"/);
  });
});

describe("public-api crosschainMessageRows", () => {
  const node = (overrides: Record<string, unknown> = {}) => ({
    id: `0x${"c1".repeat(32)}`,
    index: 0,
    poolId: "281474976710657",
    fromCentrifugeId: "1",
    toCentrifugeId: "2",
    messageType: "ManagerCallFromHub",
    status: "AWAITING_BATCH_DELIVERY",
    failReason: null,
    executedAt: null,
    executedAtTxHash: null,
    failedAt: null,
    clearedAt: null,
    crosschainPayload: { status: "UNDERPAID" },
    ...overrides,
  });

  it("reads the status of the batch each message travels in, null while the message is unlinked", async () => {
    const execute = vi.fn().mockResolvedValue({
      crosschainMessages: {
        totalCount: 2,
        nodes: [node({ index: 1, crosschainPayload: null }), node()],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("crosschainMessageRows", {
      ids: [`0x${"C1".repeat(32)}`],
    })) as any[];

    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain("crosschainPayload { status }");
    expect(execute.mock.calls[0]![1]).toMatchObject({
      ids: [`0x${"c1".repeat(32)}`],
    });
    expect(
      rows.map((row) => [row.index, row.status, row.payloadStatus]),
    ).toEqual([
      [0, "AwaitingBatchDelivery", "Underpaid"],
      [1, "AwaitingBatchDelivery", null],
    ]);
  });

  it("refuses a payload status it does not know rather than passing it through", async () => {
    const execute = vi.fn().mockResolvedValue({
      crosschainMessages: {
        totalCount: 1,
        nodes: [node({ crosschainPayload: { status: "LOST" } })],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await expect(
      query("crosschainMessageRows", { ids: [`0x${"c1".repeat(32)}`] }),
    ).rejects.toThrow('crosschain_payload.status "LOST"');
  });
});

describe("sharePriceUpdates", () => {
  const SHARE_CLASS = "0x000100000000000f0000000000000001";
  const OTHER_SHARE_CLASS = "0x00010000000000100000000000000001";

  const DAILY = "snapshot:DailySnapshotTrigger";
  const UPDATE = "shareClassManager:UpdatePricePoolPerShare";
  const SHARE_CLASS_UPDATE = "shareClassManager:UpdateShareClass";

  const row = (
    id: string,
    timestamp: string,
    tokenPriceComputedAt: string | null,
    trigger = UPDATE,
    triggerBlockTimestamp = timestamp,
  ) => ({
    id,
    timestamp,
    trigger,
    triggerBlockTimestamp,
    tokenPrice: tokenPriceComputedAt === null ? "0" : "1006159296891391412",
    tokenPriceComputedAt,
  });

  /**
   * A `tokenSnapshots` table behind the connection the document asks for: it
   * applies the document's own `filter`, `first` and `after` and orders by
   * timestamp, as the primary key does within one share class, so a resolver
   * that drops the token filter, the bounds or a page changes the answer.
   */
  function snapshotsTable(table: ReturnType<typeof row>[]) {
    return vi.fn(async (_document: string, variables: any) => {
      const { filter, first, after } = variables;
      const matching = table
        .filter((r) => r.id === filter.id.equalTo)
        .filter(
          (r) =>
            filter.timestamp?.greaterThanOrEqualTo === undefined ||
            Date.parse(r.timestamp) >=
              Date.parse(filter.timestamp.greaterThanOrEqualTo),
        )
        .filter(
          (r) =>
            filter.timestamp?.lessThanOrEqualTo === undefined ||
            Date.parse(r.timestamp) <=
              Date.parse(filter.timestamp.lessThanOrEqualTo),
        )
        .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
      const start = after === null ? 0 : Number(after);
      const page = matching.slice(start, start + first);
      const end = start + page.length;
      return {
        tokenSnapshots: {
          pageInfo: {
            hasNextPage: end < matching.length,
            endCursor: String(end),
          },
          nodes: page.map(({ id: _id, ...node }) => node),
        },
      };
    });
  }

  const table = [
    row(
      SHARE_CLASS,
      "2026-08-27T00:00:00.000000+00:00",
      "2026-08-25T12:00:00.000000+00:00",
      DAILY,
      "2026-08-27T00:38:23.000000+00:00",
    ),
    row(
      SHARE_CLASS,
      "2026-08-27T21:20:47.000000+00:00",
      "2026-08-26T12:00:00.000000+00:00",
    ),
    row(
      SHARE_CLASS,
      "2026-08-28T00:00:00.000000+00:00",
      "2026-08-26T12:00:00.000000+00:00",
      DAILY,
      "2026-08-28T00:44:47.000000+00:00",
    ),
    row(
      SHARE_CLASS,
      "2026-08-29T00:00:00.000000+00:00",
      null,
      SHARE_CLASS_UPDATE,
    ),
    row(
      OTHER_SHARE_CLASS,
      "2026-08-27T12:00:00.000000+00:00",
      "2026-08-27T11:00:00.000000+00:00",
    ),
  ];

  it("rejects an unknown param, a malformed token id and a bound that is not an ISO instant", () => {
    const { params } = sdkCatalogue.sharePriceUpdates;

    expect(params.safeParse({ tokenId: SHARE_CLASS }).success).toBe(true);
    expect(
      params.safeParse({
        tokenId: SHARE_CLASS,
        from: "2026-08-27T00:00:00Z",
        to: "2026-08-28T00:00:00Z",
      }).success,
    ).toBe(true);
    expect(params.safeParse({ tokenId: SHARE_CLASS, limit: 10 }).success).toBe(
      false,
    );
    expect(params.safeParse({ tokenId: "0x1234" }).success).toBe(false);
    expect(
      params.safeParse({ tokenId: SHARE_CLASS, from: "2026-08-27" }).success,
    ).toBe(false);
  });

  it("is refused on api-v3 rather than answered from a document that cannot express it", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });

    await expect(
      query("sharePriceUpdates", { tokenId: SHARE_CLASS }),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("asks for one share class's rows oldest first and selects the five fields the SDK reads", async () => {
    const execute = snapshotsTable(table);
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("sharePriceUpdates", { tokenId: SHARE_CLASS });

    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain("tokenSnapshots(");
    expect(document).toContain("orderBy: PRIMARY_KEY_ASC");
    expect(document).toContain("pageInfo { hasNextPage endCursor }");
    for (const field of [
      "timestamp",
      "trigger",
      "triggerBlockTimestamp",
      "tokenPrice",
      "tokenPriceComputedAt",
    ]) {
      expect(document).toMatch(new RegExp(`nodes \\{[^}]*\\b${field}\\b`));
    }
    expect(execute.mock.calls[0]![1]).toMatchObject({
      filter: { id: { equalTo: SHARE_CLASS } },
    });
    expect((execute.mock.calls[0]![1] as any).filter.timestamp).toBeUndefined();
  });

  it("returns every row of the share class whatever trigger wrote it, with its trigger and block time, nothing of another share class", async () => {
    const query = createGraphqlQueries({
      execute: snapshotsTable(table),
      target: "public-api",
    });

    const rows = (await query("sharePriceUpdates", {
      tokenId: SHARE_CLASS,
    })) as any[];

    expect(rows.map((r) => [r.timestamp, r.trigger])).toEqual([
      ["2026-08-27T00:00:00.000000+00:00", DAILY],
      ["2026-08-27T21:20:47.000000+00:00", UPDATE],
      ["2026-08-28T00:00:00.000000+00:00", DAILY],
      ["2026-08-29T00:00:00.000000+00:00", SHARE_CLASS_UPDATE],
    ]);
    expect(rows[1]).toEqual({
      timestamp: "2026-08-27T21:20:47.000000+00:00",
      trigger: UPDATE,
      triggerBlockTimestamp: "2026-08-27T21:20:47.000000+00:00",
      tokenPrice: "1006159296891391412",
      tokenPriceComputedAt: "2026-08-26T12:00:00.000000+00:00",
    });
    expect(rows[3].tokenPriceComputedAt).toBeNull();
  });

  it("bounds the range on timestamp, inclusive at both ends, when from and to are given", async () => {
    const execute = snapshotsTable(table);
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const bounded = (await query("sharePriceUpdates", {
      tokenId: SHARE_CLASS,
      from: "2026-08-27T21:20:47.000Z",
      to: "2026-08-28T00:00:00.000Z",
    })) as any[];

    expect(bounded.map((r) => r.timestamp)).toEqual([
      "2026-08-27T21:20:47.000000+00:00",
      "2026-08-28T00:00:00.000000+00:00",
    ]);
    expect((execute.mock.calls[0]![1] as any).filter.timestamp).toEqual({
      greaterThanOrEqualTo: "2026-08-27T21:20:47.000Z",
      lessThanOrEqualTo: "2026-08-28T00:00:00.000Z",
    });

    const fromOnly = (await query("sharePriceUpdates", {
      tokenId: SHARE_CLASS,
      from: "2026-08-28T00:00:00.000Z",
    })) as any[];
    expect(fromOnly).toHaveLength(2);
    expect((execute.mock.calls[1]![1] as any).filter.timestamp).toEqual({
      greaterThanOrEqualTo: "2026-08-28T00:00:00.000Z",
    });

    const toOnly = (await query("sharePriceUpdates", {
      tokenId: SHARE_CLASS,
      to: "2026-08-27T00:00:00.000Z",
    })) as any[];
    expect(toOnly).toHaveLength(1);
    expect((execute.mock.calls[2]![1] as any).filter.timestamp).toEqual({
      lessThanOrEqualTo: "2026-08-27T00:00:00.000Z",
    });
  });

  it("follows the cursor past the page size instead of truncating at it", async () => {
    const execute = snapshotsTable(table);
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 3,
    });

    const rows = (await query("sharePriceUpdates", {
      tokenId: SHARE_CLASS,
    })) as any[];

    expect(rows).toHaveLength(4);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]![1]).toMatchObject({ first: 3, after: null });
    expect(execute.mock.calls[1]![1]).toMatchObject({ first: 3, after: "3" });
  });

  it("answers an empty list for a share class with no rows", async () => {
    const query = createGraphqlQueries({
      execute: snapshotsTable([]),
      target: "public-api",
    });

    expect(await query("sharePriceUpdates", { tokenId: SHARE_CLASS })).toEqual(
      [],
    );
  });

  it("keeps a null price field null rather than the string 'null'", async () => {
    const execute = vi.fn().mockResolvedValue({
      tokenSnapshots: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            timestamp: "2026-08-27T00:00:00.000000+00:00",
            trigger: DAILY,
            triggerBlockTimestamp: null,
            tokenPrice: null,
            tokenPriceComputedAt: null,
          },
        ],
      },
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(await query("sharePriceUpdates", { tokenId: SHARE_CLASS })).toEqual([
      {
        timestamp: "2026-08-27T00:00:00.000000+00:00",
        trigger: DAILY,
        triggerBlockTimestamp: null,
        tokenPrice: null,
        tokenPriceComputedAt: null,
      },
    ]);
  });
});

describe("holdingEscrowDailySnapshots", () => {
  const SHARE_CLASS = "0x00040000000000010000000000000001";
  const ASSET = "20769187434139310514121985316880385";
  const ESCROW = "0x8acfb448f50481a74062f0b2001ffd7aac114c53";
  const CHECKSUMMED = "0x8ACFb448F50481a74062F0b2001FFd7aaC114C53";

  const params = (escrowAddress = ESCROW, limit?: number) => ({
    tokenId: SHARE_CLASS,
    assetId: ASSET,
    escrowAddress,
    ...(limit !== undefined ? { limit } : {}),
  });

  const answer = (
    nodes: unknown[],
    asset: { decimals: unknown } | null = { decimals: 6 },
  ) => ({
    holdingEscrow: { asset, snapshots: { nodes } },
  });

  it("rejects an unknown param, a malformed escrow, a non-canonical asset id and a limit above the ceiling", () => {
    const schema = sdkCatalogue.holdingEscrowDailySnapshots.params;

    expect(schema.safeParse(params()).success).toBe(true);
    expect(schema.safeParse(params(CHECKSUMMED, 365)).success).toBe(true);
    expect(schema.safeParse({ ...params(), days: 30 }).success).toBe(false);
    expect(schema.safeParse(params("0x1234")).success).toBe(false);
    expect(schema.safeParse({ ...params(), assetId: "0042" }).success).toBe(
      false,
    );
    expect(schema.safeParse(params(ESCROW, 1001)).success).toBe(false);
    expect(schema.safeParse(params(ESCROW, 0)).success).toBe(false);
  });

  it("is refused on api-v3 rather than answered from a document that cannot express it", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });

    await expect(
      query("holdingEscrowDailySnapshots", params()),
    ).rejects.toThrow(/api-v3/);
    expect(execute).not.toHaveBeenCalled();
  });

  it("reads the escrow's asset decimals and snapshots relation newest first, limit rows, defaulting to the catalogue ceiling", async () => {
    const execute = vi.fn().mockResolvedValue(answer([]));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("holdingEscrowDailySnapshots", params());
    await query("holdingEscrowDailySnapshots", params(ESCROW, 365));

    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain(
      "holdingEscrow(tokenId: $tokenId, assetId: $assetId, escrowAddress: $escrowAddress)",
    );
    expect(document).toContain("asset { decimals }");
    expect(document).toContain(
      "snapshots(first: $first, orderBy: PRIMARY_KEY_DESC)",
    );
    expect(document).toMatch(/nodes \{\s*timestamp assetAmount\s*\}/);
    expect(execute.mock.calls[0]![1]).toEqual({
      tokenId: SHARE_CLASS,
      assetId: ASSET,
      escrowAddress: ESCROW,
      first: 1000,
    });
    expect(execute.mock.calls[1]![1]).toMatchObject({ first: 365 });
  });

  it("asks for a checksummed escrow lowercase, as chain_v1 stores it", async () => {
    const execute = vi.fn().mockResolvedValue(answer([]));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("holdingEscrowDailySnapshots", params(CHECKSUMMED));

    expect(execute.mock.calls[0]![1]).toMatchObject({ escrowAddress: ESCROW });
  });

  it("returns the asset's decimals and the rows in the order the relation gave them, with only timestamp and amount", async () => {
    const execute = vi.fn().mockResolvedValue(
      answer(
        [
          {
            timestamp: "2026-12-12T00:00:00.000000+00:00",
            assetAmount: "980004",
          },
          {
            timestamp: "2026-12-11T00:00:00.000000+00:00",
            assetAmount: "1000000",
          },
        ],
        { decimals: 18 },
      ),
    );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(await query("holdingEscrowDailySnapshots", params())).toEqual({
      assetDecimals: 18,
      snapshots: [
        {
          timestamp: "2026-12-12T00:00:00.000000+00:00",
          assetAmount: "980004",
        },
        {
          timestamp: "2026-12-11T00:00:00.000000+00:00",
          assetAmount: "1000000",
        },
      ],
    });
  });

  it("answers null for an escrow the indexer does not know", async () => {
    const execute = vi.fn().mockResolvedValue({ holdingEscrow: null });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(await query("holdingEscrowDailySnapshots", params())).toBeNull();
  });

  it("answers null decimals, not a guess, when the indexer has no row for the asset", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue(
        answer(
          [{ timestamp: "2026-12-12T00:00:00.000000+00:00", assetAmount: "1" }],
          null,
        ),
      );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(await query("holdingEscrowDailySnapshots", params())).toMatchObject({
      assetDecimals: null,
    });
  });

  it("keeps a null amount null rather than the string 'null'", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue(
        answer([
          { timestamp: "2026-12-12T00:00:00.000000+00:00", assetAmount: null },
        ]),
      );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(await query("holdingEscrowDailySnapshots", params())).toEqual({
      assetDecimals: 6,
      snapshots: [
        { timestamp: "2026-12-12T00:00:00.000000+00:00", assetAmount: null },
      ],
    });
  });
});
describe("onchainPmExecutions", () => {
  const POOL_ID = "281474976710657";
  const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

  function execution(
    kind: string,
    createdAt: string,
    logIndex: number,
    tx = TX(1),
  ) {
    return {
      kind,
      centrifugeId: 1,
      strategistAddress: "0x00000000000000000000000000000000000000aa",
      scriptHash: `0x${"ab".repeat(32)}`,
      createdAt,
      createdAtTxHash: tx,
      logIndex: String(logIndex),
    };
  }

  function page(
    nodes: unknown[],
    endCursor: string | null,
    hasNextPage = false,
  ) {
    return {
      onchainPmExecutions: { pageInfo: { hasNextPage, endCursor }, nodes },
    };
  }

  it("filters on the pool and orders newest first with the primary key as tie-break, so paging is stable", async () => {
    const execute = vi.fn().mockResolvedValue(page([], null));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("onchainPmExecutions", { poolId: POOL_ID, limit: 20 });

    const document = execute.mock.calls[0]![0] as string;
    expect(document).toContain("filter: { poolId: { equalTo: $poolId } }");
    expect(document).toContain("orderBy: [CREATED_AT_DESC, PRIMARY_KEY_DESC]");
    expect(document).toContain("$poolId: BigFloat!");
    expect(execute.mock.calls[0]![1]).toEqual({
      poolId: POOL_ID,
      first: 20,
      after: null,
    });
  });

  it("leaves out callback runs and types the network and log index", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue(
        page(
          [
            execution("SCRIPT", "2026-12-02T10:00:00+00:00", 3, TX(2)),
            execution("CALLBACK", "2026-12-02T10:00:00+00:00", 2, TX(2)),
            execution("SCRIPT", "2026-12-01T10:00:00+00:00", 7),
          ],
          "c1",
        ),
      );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = await query("onchainPmExecutions", { poolId: POOL_ID });

    expect(rows).toEqual([
      {
        centrifugeId: "1",
        strategistAddress: "0x00000000000000000000000000000000000000aa",
        scriptHash: `0x${"ab".repeat(32)}`,
        createdAt: "2026-12-02T10:00:00+00:00",
        createdAtTxHash: TX(2),
        logIndex: 3,
      },
      {
        centrifugeId: "1",
        strategistAddress: "0x00000000000000000000000000000000000000aa",
        scriptHash: `0x${"ab".repeat(32)}`,
        createdAt: "2026-12-01T10:00:00+00:00",
        createdAtTxHash: TX(1),
        logIndex: 7,
      },
    ]);
  });

  it("reads on past callbacks until limit script runs are collected, and no further", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          [
            execution("CALLBACK", "2026-12-03T00:00:00+00:00", 2),
            execution("SCRIPT", "2026-12-03T00:00:00+00:00", 1),
          ],
          "c1",
          true,
        ),
      )
      .mockResolvedValueOnce(
        page(
          [
            execution("SCRIPT", "2026-12-02T00:00:00+00:00", 1, TX(2)),
            execution("SCRIPT", "2026-12-01T00:00:00+00:00", 1, TX(3)),
          ],
          "c2",
          true,
        ),
      )
      .mockRejectedValue(new Error("read past the limit"));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("onchainPmExecutions", {
      poolId: POOL_ID,
      limit: 2,
    })) as any[];

    expect(rows.map((row) => row.createdAtTxHash)).toEqual([TX(1), TX(2)]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]![1]).toEqual({
      poolId: POOL_ID,
      first: 2,
      after: "c1",
    });
  });

  it("returns fewer than limit when the log ends", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue(
        page([execution("CALLBACK", "2026-12-03T00:00:00+00:00", 2)], null),
      );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    expect(
      await query("onchainPmExecutions", { poolId: POOL_ID, limit: 5 }),
    ).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("refuses a kind it does not know rather than counting it as a script run", async () => {
    const execute = vi
      .fn()
      .mockResolvedValue(
        page([execution("FLASH_LOAN", "2026-12-03T00:00:00+00:00", 2)], null),
      );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await expect(
      query("onchainPmExecutions", { poolId: POOL_ID }),
    ).rejects.toThrow('kind "FLASH_LOAN"');
  });

  it("refuses a page that reports another page but no new cursor, rather than looping", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce(page([], "same", true))
      .mockResolvedValueOnce(page([], "same", true))
      .mockRejectedValue(new Error("read past the guard"));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await expect(
      query("onchainPmExecutions", { poolId: POOL_ID }),
    ).rejects.toThrow("no new cursor");
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("rejects a non-canonical pool id, an unknown key and a limit past the page ceiling", () => {
    const { params } = sdkCatalogue.onchainPmExecutions;
    expect(params.safeParse({ poolId: "007" }).success).toBe(false);
    expect(params.safeParse({ poolId: POOL_ID, first: 10 }).success).toBe(
      false,
    );
    expect(params.safeParse({ poolId: POOL_ID, limit: 1001 }).success).toBe(
      false,
    );
    expect(params.parse({ poolId: POOL_ID })).toEqual({
      poolId: POOL_ID,
      limit: 1000,
    });
  });

  it("is refused on api-v3, which never had the table", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });

    await expect(
      query("onchainPmExecutions", { poolId: POOL_ID }),
    ).rejects.toThrow("api-v3");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("poolSummaries", () => {
  const TOKEN = "0x00010000000000010001000000000001";
  const OTHER_TOKEN = "0x00010000000000020001000000000001";
  const connection = (nodes: unknown[]) => ({
    totalCount: nodes.length,
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes,
  });
  // A connection cut after its first `held` rows, as the document returns it.
  const cut = (nodes: any[], held: number) => ({
    totalCount: nodes.length,
    pageInfo: { hasNextPage: true, endCursor: String(nodes[held - 1].key) },
    nodes: nodes.slice(0, held),
  });
  // A cursor page: the rows after the keyed row, as a primary-key cursor reads them.
  const after = (rows: any[], cursor: string | null, first: number) => {
    const rest = rows.filter(
      (row) => cursor === null || row.key > Number(cursor),
    );
    const nodes = rest.slice(0, first);
    return {
      totalCount: rows.length,
      pageInfo: {
        hasNextPage: rest.length > first,
        endCursor: nodes.length ? String(nodes[nodes.length - 1].key) : null,
      },
      nodes,
    };
  };

  function token(id: string) {
    return {
      id,
      name: "Token",
      symbol: "TKN",
      decimals: 18,
      tokenPrice: "1000000000000000000",
      tokenPriceComputedAt: "2026-12-01T00:00:00.000000+00:00",
      tokenInstances: connection([
        { centrifugeId: 1, totalIssuance: "5000000000000000000" },
      ]),
      vaults: connection([
        {
          assetId: "5192296858534827628530496329220097",
          centrifugeId: 1,
          status: "LINKED",
        },
      ]),
      epochOutstandingInvests: connection([
        {
          assetId: "5192296858534827628530496329220097",
          pendingAssetsAmount: "1000000",
          asset: { decimals: 6 },
        },
      ]),
      epochOutstandingRedeems: connection([]),
      epochInvestOrders: connection([]),
      epochRedeemOrders: connection([]),
    };
  }

  function indexer(tokens: unknown[], pendingInvestOrders: unknown[] = []) {
    return {
      pools: connection([
        {
          id: "281474976710657",
          centrifugeId: 1,
          decimals: 18,
          currency: "840",
          currencyAsset: {
            name: "United States Dollar",
            symbol: "USD",
            decimals: 18,
          },
          tokens: connection(tokens),
        },
      ]),
      pendingInvestOrders: connection(pendingInvestOrders),
      pendingRedeemOrders: connection([]),
      holdingEscrows: connection([
        {
          tokenId: TOKEN,
          assetId: "5192296858534827628530496329220097",
          assetPrice: "1000000000000000000",
          escrow: { protocolVersion: "3.3" },
          holding: { assetId: "5192296858534827628530496329220097" },
          asset: { decimals: 6 },
        },
      ]),
    };
  }

  it("reads every pool, its share classes and their orders in one request, grouping the token-less tables by token", async () => {
    const execute = vi.fn().mockResolvedValue(
      indexer(
        [token(TOKEN), token(OTHER_TOKEN)],
        [
          {
            tokenId: TOKEN,
            assetId: "5192296858534827628530496329220097",
            queuedAssetsAmount: "7",
          },
          {
            tokenId: OTHER_TOKEN,
            assetId: "5192296858534827628530496329220097",
            queuedAssetsAmount: "9",
          },
        ],
      ),
    );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("poolSummaries", { orderTotals: true })) as any[];

    expect(execute).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "281474976710657",
      centrifugeId: "1",
      decimals: 18,
      currency: "840",
      currencyAsset: {
        name: "United States Dollar",
        symbol: "USD",
        decimals: 18,
      },
    });
    const [first, second] = rows[0].tokens;
    expect(first.instances).toEqual([
      { centrifugeId: "1", totalIssuance: "5000000000000000000" },
    ]);
    expect(first.orders.vaults).toEqual([
      {
        assetId: "5192296858534827628530496329220097",
        centrifugeId: "1",
        status: "Linked",
      },
    ]);
    expect(first.orders.epochOutstandingInvests[0].assetDecimals).toBe(6);
    expect(first.orders.pendingInvestOrders).toEqual([
      {
        assetId: "5192296858534827628530496329220097",
        queuedAssetsAmount: "7",
      },
    ]);
    expect(second.orders.pendingInvestOrders).toEqual([
      {
        assetId: "5192296858534827628530496329220097",
        queuedAssetsAmount: "9",
      },
    ]);
    expect(first.orders.holdingEscrows).toEqual([
      {
        assetId: "5192296858534827628530496329220097",
        assetPrice: "1000000000000000000",
        escrowProtocolVersion: "3.3",
        hasHolding: true,
        assetDecimals: 6,
      },
    ]);
    expect(second.orders.holdingEscrows).toEqual([]);
  });

  it("selects no asset on the pending orders, a relation public-api does not have there", async () => {
    const execute = vi.fn().mockResolvedValue(indexer([token(TOKEN)]));
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await query("poolSummaries", { orderTotals: true });

    const document = execute.mock.calls[0]![0] as string;
    const pending = document.slice(
      document.indexOf("pendingInvestOrders("),
      document.indexOf("pendingRedeemOrders("),
    );
    expect(pending).toContain("queuedAssetsAmount");
    expect(pending).not.toContain("asset {");
  });

  it("leaves the order collections out of the document unless orderTotals is asked", async () => {
    const execute = vi.fn().mockResolvedValue({
      pools: indexer([]).pools,
    });
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("poolSummaries", {})) as any[];

    const document = execute.mock.calls[0]![0] as string;
    expect(document).not.toContain("epochInvestOrders");
    expect(document).not.toContain("holdingEscrows");
    expect(rows[0].tokens).toEqual([]);
  });

  it("reads an order table past the page by cursor in primary-key order, so a row written mid-read is neither repeated nor skipped", async () => {
    const approval = (key: number) => ({
      key,
      assetId: "5192296858534827628530496329220097",
      approvedAt: "2026-12-01T00:00:00.000000+00:00",
      issuedAt: null,
      approvedAssetsAmount: String(key),
      asset: { decimals: 6 },
    });
    const approvals = [approval(10), approval(20), approval(30)];
    const first = indexer([
      { ...token(TOKEN), epochInvestOrders: cut(approvals, 1) },
    ]);
    const execute = vi.fn(async (document: string, variables: any) => {
      if (document.includes("pools(")) {
        return first;
      }
      if (document.includes("epochInvestOrders(")) {
        expect(variables.tokenId).toBe(TOKEN);
        const page = after(approvals, variables.after, variables.first);
        // A row with a lower key lands after the first page: an offset would read a row twice.
        if (variables.after === "10" && approvals.length === 3) {
          approvals.unshift(approval(5));
        }
        return { token: { epochInvestOrders: page } };
      }
      throw new Error(`unexpected document ${document}`);
    });
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 1,
    });

    const rows = (await query("poolSummaries", { orderTotals: true })) as any[];

    const followUps = execute.mock.calls.slice(1).map(([document]) => document);
    expect(
      followUps.every((document) => document.includes("after: $after")),
    ).toBe(true);
    expect(followUps.some((document) => document.includes("offset"))).toBe(
      false,
    );
    expect(
      rows[0].tokens[0].orders.epochInvestOrders.map(
        (row: any) => row.approvedAssetsAmount,
      ),
    ).toEqual(["10", "20", "30"]);
  });

  it("reads a share class's vaults past the cap through its token, rather than failing every pool", async () => {
    const vault = (key: number) => ({
      key,
      assetId: "5192296858534827628530496329220097",
      centrifugeId: key,
      status: "LINKED",
    });
    const vaults = [vault(1), vault(2)];
    const first = indexer([{ ...token(TOKEN), vaults: cut(vaults, 1) }]);
    const execute = vi.fn(async (document: string, variables: any) =>
      document.includes("pools(")
        ? first
        : {
            token: { vaults: after(vaults, variables.after, variables.first) },
          },
    );
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 1,
    });

    const rows = (await query("poolSummaries", { orderTotals: true })) as any[];

    expect(
      rows[0].tokens[0].orders.vaults.map((row: any) => row.centrifugeId),
    ).toEqual(["1", "2"]);
  });

  it("reads pools past the page by cursor with their share classes", async () => {
    const one = indexer([token(TOKEN)]);
    const pool = one.pools.nodes[0]!;
    const execute = vi.fn(async (_document: string, variables: any) =>
      variables.after === null
        ? {
            ...one,
            pools: {
              totalCount: 2,
              pageInfo: { hasNextPage: true, endCursor: "p1" },
              nodes: [pool],
            },
          }
        : {
            pools: {
              totalCount: 2,
              pageInfo: { hasNextPage: false, endCursor: "p2" },
              nodes: [{ ...pool, id: "281474976710658" }],
            },
          },
    );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    const rows = (await query("poolSummaries", { orderTotals: true })) as any[];

    expect(rows.map((row) => row.id)).toEqual([
      "281474976710657",
      "281474976710658",
    ]);
    expect(execute.mock.calls[1]![0]).not.toContain("holdingEscrows");
  });

  it("reads on past the cap at most four connections at a time", async () => {
    const pools = Array.from({ length: 6 }, (_, i) => {
      const id = `0x000100000000000${i + 1}0001000000000001`;
      const rows = [
        { key: 1, centrifugeId: 1, totalIssuance: "1" },
        { key: 2, centrifugeId: 2, totalIssuance: "2" },
      ];
      return {
        id,
        rows,
        token: { ...token(id), tokenInstances: cut(rows, 1) },
      };
    });
    const document = indexer([]);
    document.pools = connection(
      pools.map((p, i) => ({
        ...document.pools.nodes[0]!,
        id: String(281474976710657 + i),
        tokens: connection([p.token]),
      })),
    ) as any;
    let inFlight = 0;
    let most = 0;
    const execute = vi.fn(async (query: string, variables: any) => {
      if (query.includes("pools(")) {
        return document;
      }
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      const held = pools.find((p) => p.id === variables.tokenId)!;
      return {
        token: {
          tokenInstances: after(held.rows, variables.after, variables.first),
        },
      };
    });
    const query = createGraphqlQueries({
      execute,
      target: "public-api",
      dimensionCap: 1,
    });

    await query("poolSummaries", { orderTotals: true });

    expect(most).toBe(4);
    expect(execute).toHaveBeenCalledTimes(1 + 6 * 2);
  });

  it("fails when a page claims another but names no new cursor, rather than loop or return a short read", async () => {
    const first: any = indexer([token(TOKEN)]);
    first.holdingEscrows = {
      totalCount: 2,
      pageInfo: { hasNextPage: true, endCursor: "1" },
      nodes: first.holdingEscrows.nodes,
    };
    const execute = vi.fn(async (document: string) =>
      document.includes("pools(")
        ? first
        : {
            holdingEscrows: {
              totalCount: 2,
              pageInfo: { hasNextPage: true, endCursor: null },
              nodes: [],
            },
          },
    );
    const query = createGraphqlQueries({ execute, target: "public-api" });

    await expect(query("poolSummaries", { orderTotals: true })).rejects.toThrow(
      /another page but no new cursor/,
    );
  });

  it("is refused on api-v3, which has none of the relations it reads through", async () => {
    const execute = vi.fn();
    const query = createGraphqlQueries({ execute, target: "api-v3" });

    await expect(query("poolSummaries", { orderTotals: true })).rejects.toThrow(
      "api-v3",
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
