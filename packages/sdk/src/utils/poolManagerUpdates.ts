import type { HexString } from '../types/index.js'

export type PoolManagerUpdate = { address: HexString; canManage: boolean }

/**
 * Orders local `updateHubManager` calls and refuses a batch that would leave the pool without a manager.
 * A repeated address is refused: the non-empty check reads the batch in caller order, but the signer's own
 * update is moved last, so `[{ S, false }, { S, true }]` would pass the check and then revoke `S`.
 */
export function orderPoolManagerUpdates(
  existingManagers: HexString[],
  updates: PoolManagerUpdate[],
  signingAddress: HexString
): PoolManagerUpdate[] {
  const seen = new Set<string>()
  for (const { address } of updates) {
    const addr = address.toLowerCase()
    if (seen.has(addr)) throw new Error(`Duplicate pool manager update for ${address}`)
    seen.add(addr)
  }

  const leftManagers = new Set(existingManagers.map((address) => address.toLowerCase()))
  for (const { address, canManage } of updates) {
    if (canManage) leftManagers.add(address.toLowerCase())
    else leftManagers.delete(address.toLowerCase())
  }
  if (leftManagers.size === 0) {
    throw new Error('Cannot remove all pool managers')
  }

  // The signer's own update goes last, so it is not removed before the other updates run.
  const signer = signingAddress.toLowerCase()
  return [
    ...updates.filter(({ address }) => address.toLowerCase() !== signer),
    ...updates.filter(({ address }) => address.toLowerCase() === signer),
  ]
}
