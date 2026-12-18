import {
  bigintOf,
  capitalizeFirstLetter,
  choice,
  booleanOf,
  decodeRestrictionPayload,
  describeRestriction,
  line,
  managerKindLabel,
  shortAddress,
} from './crosschainFormat.js'
import type { CrosschainMessageDescriptionContext } from './crosschainMessageDescription.js'

/**
 * A Hub call in an operator's words, and whether it grants access: `true` for an addition (a manager, an investor, an
 * unfreeze), `false` for a removal, `null` when the call neither grants nor removes, or the SDK cannot tell.
 * `setAdapters` is always `null`: whether a new set widens who can deliver messages needs the current set, which the
 * call does not carry.
 */
export type HubCallDescription = { line: string; grants: boolean | null }

/**
 * One line for a Hub call the SDK decoded (`functionName` and `args` as `PoolAuthorization` carries them), e.g.
 * `"Add 0x42b...000 as spoke manager on Base"` or `"Remove 0xabc...123 as investor on Ethereum"`, with whether it
 * grants access. Network names come from `context.networks`; `context.at` (when the call was scheduled) tells a
 * membership removal from a membership that ends later. Returns `undefined` for a function it does not describe, which
 * keeps its catalogue name.
 */
export function describeHubCall(
  functionName: string,
  args: Readonly<Record<string, unknown>> | null | undefined,
  context: CrosschainMessageDescriptionContext = {}
): HubCallDescription | undefined {
  if (!args) return undefined
  const network = (centrifugeId: unknown) => {
    const id = bigintOf(centrifugeId)
    if (id === undefined) return undefined
    return `on ${capitalizeFirstLetter(context.networks?.[Number(id)]) ?? `network ${id}`}`
  }
  const grants = (flag: unknown) => booleanOf(flag) ?? null

  switch (functionName) {
    case 'updateManager':
      return {
        line: line(
          choice(args.canManage, 'Add', 'Remove'),
          shortAddress(args.who),
          'as',
          managerKindLabel(args.kind),
          network(args.centrifugeId)
        ),
        grants: grants(args.canManage),
      }
    case 'updateHubManager':
      return {
        line: line(choice(args.canManage, 'Add', 'Remove'), shortAddress(args.who), 'as hub manager'),
        grants: grants(args.canManage),
      }
    case 'updateBalanceSheetManager':
      return {
        line: line(
          choice(args.canManage, 'Add', 'Remove'),
          shortAddress(args.who),
          'as balance sheet manager',
          network(args.centrifugeId)
        ),
        grants: grants(args.canManage),
      }
    case 'updateRestriction':
      return describeRestriction(decodeRestrictionPayload(args.payload), context.at, network(args.centrifugeId))
    case 'setAdapters': {
      const adapters = Array.isArray(args.localAdapters) ? args.localAdapters.length : undefined
      const threshold = bigintOf(args.threshold)
      const set = line(
        'Set',
        adapters !== undefined && String(adapters),
        adapters === 1 ? 'adapter' : 'adapters',
        network(args.centrifugeId)
      )
      return {
        line: threshold === undefined ? set : `${set}, ${threshold} of ${adapters ?? '?'} must confirm`,
        grants: null,
      }
    }
    case 'setRequestManager': {
      // The hub manager is the contract the Hub trusts; zero on both sides clears the request manager.
      const hub = shortAddress(args.hubManager)
      const spoke = shortAddress(args.spokeManager)
      const cleared = bigintOf(args.hubManager) === 0n && bigintOf(args.spokeManager) === 0n
      if (cleared) return { line: line('Clear request manager', network(args.centrifugeId)), grants: false }
      return {
        line: line(
          'Set request manager',
          network(args.centrifugeId),
          'to',
          hub,
          'on the hub and',
          spoke,
          'on the spoke'
        ),
        grants: true,
      }
    }
    default:
      return undefined
  }
}
