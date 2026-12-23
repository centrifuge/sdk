import {
  MessageTypeV3_3,
  messageV3_3,
  VAULT_UPDATE_SUBTYPE,
  type CrosschainMessageV3_3,
} from "../messages";
import { parseUint128 } from "../builders/money";
import type { OnboardSpokeInput } from "./builders";

/** `LIGHT_CALL_GAS` in `V33MigrationState.sol`: the extra gas of every hub call the onboard relay sends without a budget. */
export const MIGRATION_LIGHT_CALL_GAS = 200_000n;

/**
 * The messages one `relayOnboardSpoke` call sends toward its spoke, in the
 * order `V33HubOnboard.executeOnboardSpoke` sends them, each with the extra gas
 * it carries. The Gateway prices the batch at the sum of their gas, so a quote
 * of fewer messages, or of one without its budget, reverts `NotEnoughGas`.
 *
 * The contract sends a share price notify only for a class whose hub price
 * was computed (`pricePoolPerShare.computedAt != 0`). `pricedScIds` names
 * those classes; without it every class is counted, an upper bound the
 * Gateway refunds but that can push a slice over `maxBatchGasLimit`.
 */
export function onboardSpokeMessages(
  poolId: string,
  input: OnboardSpokeInput,
  pricedScIds?: readonly string[],
): CrosschainMessageV3_3[] {
  const priced =
    pricedScIds && new Set(pricedScIds.map((scId) => scId.toLowerCase()));
  const gas = (value: string, field: string) =>
    parseUint128(value, `onboardSpokeMessages.${field}`);
  const relay = (extraGasLimit: bigint) =>
    messageV3_3(MessageTypeV3_3.ManagerCallFromHub, poolId, extraGasLimit);
  const light = () => relay(MIGRATION_LIGHT_CALL_GAS);
  const messages: CrosschainMessageV3_3[] = [];

  if (input.scIds.length > 0) {
    messages.push(relay(gas(input.linkGas, "linkGas")));
  }
  for (const _ of input.seedQueueScIds) {
    messages.push(relay(gas(input.seedQueueGas, "seedQueueGas")));
  }
  for (const scId of input.scIds) {
    if (priced && !priced.has(scId.toLowerCase())) {
      continue;
    }
    messages.push(messageV3_3(MessageTypeV3_3.NotifyPricePoolPerShare, poolId));
  }
  for (const _ of input.assetPrices) {
    messages.push(relay(gas(input.assetPriceGas, "assetPriceGas")));
  }
  for (const _ of input.registerVaults) {
    messages.push(relay(gas(input.registerGas, "registerGas")));
  }
  for (const seed of input.registerVaults) {
    if (!seed.link) {
      continue;
    }
    messages.push({
      ...messageV3_3(
        MessageTypeV3_3.UpdateVault,
        poolId,
        MIGRATION_LIGHT_CALL_GAS,
      ),
      subtype: VAULT_UPDATE_SUBTYPE.link,
    });
  }
  for (const _ of input.configureVaults) {
    messages.push(relay(gas(input.configureGas, "configureGas")));
  }
  for (const ramp of input.ramps) {
    messages.push(relay(gas(ramp.extraGasLimit, "ramps.extraGasLimit")));
    messages.push(messageV3_3(MessageTypeV3_3.UpdateManager, poolId));
    messages.push(light());
  }
  for (const _ of input.rampConfigs) {
    messages.push(light(), light());
  }
  for (const seed of input.hookManagers) {
    messages.push(relay(gas(input.hookManagersGas, "hookManagersGas")));
    for (const _ of seed.managers) {
      messages.push(light());
    }
  }
  if (input.seedEscrow) {
    messages.push(relay(gas(input.seedGas, "seedGas")));
  }
  if (input.finalize) {
    messages.push(relay(gas(input.spokeManagersGas, "spokeManagersGas")));
    messages.push(relay(gas(input.finalizeGas, "finalizeGas")));
  }
  return messages;
}
