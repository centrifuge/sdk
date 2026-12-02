const UINT64_MAX = 2n ** 64n - 1n;

/**
 * False for a decimal string past uint64. Pool ids reach Postgres as
 * `BigInt(poolId)`, so a longer one is a database error, not a 422. Anything
 * that is not digits passes here: the schema's regex reports it, once.
 */
export function fitsUint64(value: string): boolean {
  if (!/^\d+$/.test(value)) {
    return true;
  }
  return value.length <= 20 && BigInt(value) <= UINT64_MAX;
}
