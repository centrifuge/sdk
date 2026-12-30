import { parseAbi } from 'viem'

/**
 * The one ProtocolGuardian read the SDK makes: `safe()`, the Safe that becomes a pool's AdapterFailover steward and that
 * `pool.roles()` names "Protocol Guardian". Kept out of the generated set so a book's guardian ABI is not held to it.
 */
export const PROTOCOL_GUARDIAN_SAFE_ABI = parseAbi(['function safe() view returns (address)'])
