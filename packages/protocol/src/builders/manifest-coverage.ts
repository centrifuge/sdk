import { decodeFunctionData, type AbiFunction } from "viem";

import { MessageManifestMissingError } from "../errors";
import type { BuiltProtocolCall, ProtocolContext } from "../types";

/** Hub functions whose message goes to the chain of the asset they name rather than to a `centrifugeId` argument. */
const ASSET_ROUTED = new Set(["notifyAssetPrice", "updateVault"]);

/**
 * The remote chains `built`'s Hub calls send a message to that its manifest
 * declares nothing for, in ascending order.
 *
 * A Hub call's destination is its `centrifugeId` argument, or the chain its
 * `assetId` encodes for `notifyAssetPrice` and `updateVault`. A destination on
 * the sending chain is a local call and costs nothing, and calls to any other
 * contract (a spoke, the gateway) are left to their builder's manifest. A
 * `managerCall` to the hub's own `BatchRequestManager` is local here; the
 * callback it sends on is declared by the order builders.
 */
export function uncoveredMessageDestinations(
  ctx: ProtocolContext,
  built: BuiltProtocolCall,
): number[] {
  const hub = ctx.addresses.hub?.toLowerCase();
  const calls = built.calls ?? [{ to: built.to, data: built.data }];
  const missing = new Set<number>();
  for (const call of calls) {
    if (hub === undefined || call.to.toLowerCase() !== hub) {
      continue;
    }
    const destination = hubCallDestination(ctx, call.data);
    if (destination === null || destination === ctx.centrifugeId) {
      continue;
    }
    if ((built.messages?.[destination]?.length ?? 0) === 0) {
      missing.add(destination);
    }
  }
  return [...missing].sort((a, b) => a - b);
}

/**
 * Refuses a built call that sends a message to a remote chain its manifest
 * names no message for: priced at zero, the Hub reverts `NotEnoughGas` after
 * the transaction is signed.
 *
 * @throws {MessageManifestMissingError}
 */
export function assertMessageManifestCoversHubCalls(
  ctx: ProtocolContext,
  built: BuiltProtocolCall,
): void {
  const missing = uncoveredMessageDestinations(ctx, built);
  if (missing.length > 0) {
    throw new MessageManifestMissingError(ctx.protocolVersion, missing);
  }
}

function hubCallDestination(
  ctx: ProtocolContext,
  data: `0x${string}`,
): number | null {
  let decoded: { functionName: string; args?: readonly unknown[] };
  try {
    decoded = decodeFunctionData({ abi: ctx.abis.hub, data });
  } catch {
    return null;
  }
  const args = decoded.args ?? [];
  const fn = ctx.abis.hub.find(
    (item): item is AbiFunction =>
      item.type === "function" &&
      item.name === decoded.functionName &&
      item.inputs.length === args.length,
  );
  if (fn === undefined) {
    return null;
  }
  const at = (name: string) => {
    const index = fn.inputs.findIndex((input) => input.name === name);
    return index === -1 ? undefined : args[index];
  };
  if (ASSET_ROUTED.has(fn.name)) {
    const assetId = at("assetId");
    if (typeof assetId !== "bigint") {
      return null;
    }
    const centrifugeId = Number(assetId >> 112n);
    return centrifugeId === 0 ? null : centrifugeId;
  }
  const centrifugeId = at("centrifugeId");
  return typeof centrifugeId === "number" ? centrifugeId : null;
}
