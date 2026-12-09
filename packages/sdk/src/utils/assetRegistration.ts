import { BaseError, ContractFunctionRevertedError, RawContractError } from 'viem'

/** `AssetRegistrationClosed()`, which the v3.2 Spoke's sender reverts with once the chain's v3.3 launch spell cast. */
export const ASSET_REGISTRATION_CLOSED_SELECTOR = '0x1b4a0e45'

/**
 * Whether a write reverted `AssetRegistrationClosed()`. The v3.2 Spoke's ABI does not name the error, so it surfaces
 * as an undecoded revert carrying only its selector.
 * @internal
 */
export function revertedAssetRegistrationClosed(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false
  const startsWithSelector = (data: unknown) =>
    typeof data === 'string' && data.toLowerCase().startsWith(ASSET_REGISTRATION_CLOSED_SELECTOR)
  return (
    error.walk((e) => {
      if (e instanceof ContractFunctionRevertedError)
        return startsWithSelector(e.signature) || startsWithSelector(e.raw)
      if (e instanceof RawContractError) {
        return startsWithSelector(typeof e.data === 'object' ? e.data?.data : e.data)
      }
      return false
    }) !== null
  )
}
