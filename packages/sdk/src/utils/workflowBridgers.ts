import type { MarketplaceWorkflow } from '../types/workflow.js'
import { PoolId } from './types.js'

const TRANSFER_SELECTOR = 'function crosschainTransferShares('

/**
 * The pools whose v3.3 `bridger` role a workflow needs for the OnchainPM that runs it: the pool id of each
 * `Spoke.crosschainTransferShares` action, whose owner is the OnchainPM. A transfer template names the pool of the
 * share it moves as a pinned variable (`$sharePoolId`), or the running pool itself as `$poolId`.
 *
 * @param poolId - The pool the workflow runs for, which `$poolId` stands for.
 * @param excludedActions - Indexes of the actions the policy entry leaves out; their transfers need no role.
 * @throws If a transfer action's pool id is neither a pinned variable, `$poolId` nor a literal.
 */
export function workflowBridgerPools(
  workflow: MarketplaceWorkflow,
  poolId: PoolId,
  excludedActions: number[] = []
): PoolId[] {
  const excluded = new Set(excludedActions)
  const pools = new Map<string, PoolId>()
  for (const [index, action] of workflow.actions.entries()) {
    if (excluded.has(index) || !action.selector.startsWith(TRANSFER_SELECTOR)) continue
    const reference = action.inputs[1]?.input[0]
    let raw: string | undefined
    if (reference === '$poolId') raw = poolId.toString()
    else if (reference?.startsWith('$')) raw = workflow.variables[reference.slice(1)]
    else raw = reference
    if (!raw || !/^\d+$/.test(raw)) {
      throw new Error(
        `Workflow "${workflow.workflowRef}" transfers shares, but its pool id input ${JSON.stringify(reference)} ` +
          'does not resolve to a pool id'
      )
    }
    pools.set(raw, new PoolId(raw))
  }
  return [...pools.values()]
}
