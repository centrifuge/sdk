import type { HexString } from '../types/index.js'
import { Balance, Price } from '../utils/BigInt.js'

/**
 * Formatting shared by the cross-chain message descriptions and their field lists. Not exported from the package.
 */

/** One decoded field of a cross-chain message, ready for a detail view. */
export type CrosschainMessageField = {
  /** Stable key, dotted for a nested value (`decodedPayload.data.investor`). */
  key: string
  label: string
  value: string
  /** The whole value, when `value` shows a long hash or address shortened. */
  copyValue?: string
}

export function asRecord(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
}

/** The indexer sends `data` as a JSON string; older readers hand it over already parsed. */
export function parseMessageData(data: unknown): Record<string, unknown> {
  if (typeof data === 'string') {
    try {
      return asRecord(JSON.parse(data))
    } catch {
      return {}
    }
  }
  return asRecord(data)
}

/** A string, number or bigint as a string, or `undefined` for anything else and for an empty string. */
export function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  return undefined
}

/** An integer field as a bigint, or `undefined` when it is missing or not an integer. */
export function bigintOf(value: unknown): bigint | undefined {
  const text = typeof value === 'boolean' ? undefined : scalar(value)
  if (text === undefined) return undefined
  try {
    return BigInt(text)
  } catch {
    return undefined
  }
}

export function booleanOf(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

/** Joins the parts that are present, so a missing field drops out of the line. */
export function line(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

type ShortenOptions = {
  /** Characters to show on each side of the ellipsis. @defaultValue 4 */
  charsToShow?: number
  /** Leading characters kept verbatim (e.g. `2` for the `0x` prefix). @defaultValue 2 */
  extraPrefix?: number
  /** Keep only the first N bytes before shortening. */
  relevantBytes?: number
}

/** Shortens a hex value to e.g. `0xac4...32c`, as the explorer does. */
export function shortenHex(value: string, options: ShortenOptions = {}): string {
  const { charsToShow = 4, extraPrefix = 2, relevantBytes } = options
  const relevant = relevantBytes ? value.substring(0, extraPrefix + relevantBytes * 2) : value
  if (2 * charsToShow + extraPrefix >= relevant.length) return relevant
  return `${relevant.substring(0, charsToShow + extraPrefix)}...${relevant.substring(relevant.length - charsToShow)}`
}

/**
 * A shortened address from an address or a bytes32 field, or `undefined` when the field is missing. Protocol messages
 * put an address in the first 20 bytes of a 32-byte word (`addressToBytes32` pads on the right).
 */
export function shortAddress(value: unknown): string | undefined {
  const text = scalar(value)
  return text ? shortenHex(text, { charsToShow: 3, relevantBytes: 20 }) : undefined
}

/** The full address an address or right-padded bytes32 field holds. */
export function fullAddress(value: unknown): HexString | undefined {
  const text = scalar(value)
  if (!text || !/^0x[0-9a-fA-F]{40}/.test(text)) return undefined
  return text.substring(0, 42) as HexString
}

/** A shortened decimal ID, such as an asset ID. */
export function shortId(value: unknown): string | undefined {
  const text = scalar(value)
  return text ? shortenHex(text, { extraPrefix: 0, charsToShow: 3 }) : undefined
}

const separatorsCache: { group?: string; decimal?: string } = {}

/** The runtime locale's grouping and decimal separators, as `Intl.NumberFormat` uses them. */
function separators() {
  if (separatorsCache.decimal === undefined) {
    const parts = new Intl.NumberFormat(undefined, { useGrouping: true }).formatToParts(1234567.1)
    separatorsCache.group = parts.find((part) => part.type === 'group')?.value ?? ','
    separatorsCache.decimal = parts.find((part) => part.type === 'decimal')?.value ?? '.'
  }
  return separatorsCache as { group: string; decimal: string }
}

/**
 * A scaled amount with `places` fraction digits and the runtime locale's separators. Rounds on the decimal string, so a
 * value past `Number.MAX_SAFE_INTEGER` keeps its digits.
 */
export function formatDecimal(value: Balance | Price, places = 6): string {
  const fixed = value.toDecimal().toFixed(places)
  const negative = fixed.startsWith('-')
  const [integer = '0', fraction] = (negative ? fixed.slice(1) : fixed).split('.')
  const { group, decimal } = separators()
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, group)
  return `${negative ? '-' : ''}${grouped}${fraction ? `${decimal}${fraction}` : ''}`
}

/** A raw token amount in `decimals`, or `undefined` when the field is not an integer. */
export function formatAmount(raw: unknown, decimals: number, places = 6): string | undefined {
  const value = bigintOf(raw)
  return value === undefined ? undefined : formatDecimal(new Balance(value, decimals), places)
}

/** An 18-decimal fixed-point price, as the hub sends every price. */
export function formatPrice(raw: unknown, places = 6): string | undefined {
  const value = bigintOf(raw)
  return value === undefined ? undefined : formatDecimal(new Price(value), places)
}

/** Seconds as a short duration: `1 day`, `6 hours`, `90 seconds`. */
export function formatDuration(seconds: unknown): string | undefined {
  const value = bigintOf(seconds)
  if (value === undefined) return undefined
  const n = Number(value)
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`
  if (n > 0 && n % 86400 === 0) return unit(n / 86400, 'day')
  if (n > 0 && n % 3600 === 0) return unit(n / 3600, 'hour')
  if (n > 0 && n % 60 === 0) return unit(n / 60, 'minute')
  return unit(n, 'second')
}

export function capitalizeFirstLetter(value: string | undefined): string | undefined {
  if (!value) return undefined
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** `"ThisIsMyString"` -> `"This is my string"`. */
export function unCamelCase(value: string): string {
  return value.replace(/(?<!^)[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)
}

const FIELD_LABELS: Record<string, string> = {
  poolId: 'Pool ID',
  scId: 'Share class ID',
  assetId: 'Asset ID',
  tokenId: 'Token ID',
  centrifugeId: 'Network',
  type: 'Kind',
}

/** A field name as a label: `maxPriceAge` reads "Max price age", `whoId` "Who ID". */
export function fieldLabel(key: string): string {
  if (Object.hasOwn(FIELD_LABELS, key)) return FIELD_LABELS[key]!
  const words = key
    .split(/(?=[A-Z])/)
    .map((word) => (word === 'Id' ? 'ID' : word.toLowerCase()))
    .join(' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A hex value long enough to shorten: anything longer than an 8-byte number. */
export function isLongHex(text: string): boolean {
  return /^0x[0-9a-fA-F]{17,}$/.test(text)
}

/** A field whose long hex value is shown short and copied whole. */
export function textField(key: string, label: string, text: string): CrosschainMessageField {
  return isLongHex(text)
    ? { key, label, value: shortenHex(text, { charsToShow: 4 }), copyValue: text }
    : { key, label, value: text }
}

/** `type(uint128).max`, which a limit uses for "no limit". */
export const MAX_UINT128 = 2n ** 128n - 1n

/**
 * An amount in `decimals`, or the raw integer marked `(raw)` when the decimals are not known, so an amount is never
 * left out of a line or scaled by a guess. `undefined` when the field is not an integer.
 */
export function amountOrRaw(raw: unknown, decimals: number | undefined, places = 6): string | undefined {
  const value = bigintOf(raw)
  if (value === undefined) return undefined
  return decimals === undefined ? `${value} (raw)` : formatDecimal(new Balance(value, decimals), places)
}

/** A limit: like {@link amountOrRaw}, but `unlimited` at the uint128 maximum. Only for a field that is a limit. */
export function limitOrRaw(raw: unknown, decimals: number | undefined): string | undefined {
  return bigintOf(raw) === MAX_UINT128 ? 'unlimited' : amountOrRaw(raw, decimals)
}

/** The word a flag picks; a flag that is missing says so instead of reading as either side. */
export function choice(flag: unknown, yes: string, no: string): string {
  const value = booleanOf(flag)
  if (value === true) return yes
  if (value === false) return no
  return `${yes} or ${no} (unknown)`
}

/** `ManagerKind` in MessageLib v3.3, indexed by the `UpdateManager.kind` byte. */
export const MANAGER_KINDS = ['adapter', 'gateway', 'spoke', 'bridger'] as const

/** The manager a `ManagerKind` byte names, `manager (kind 7)` for a byte the SDK does not know. */
export function managerKindLabel(kind: unknown): string {
  const value = bigintOf(kind)
  const known = value === undefined ? undefined : MANAGER_KINDS[Number(value)]
  if (known) return `${known} manager`
  return value === undefined ? 'manager' : `manager (kind ${value})`
}

/** Unix seconds as a UTC day, `2026-12-17`. */
export function formatUnixDay(seconds: unknown): string | undefined {
  const value = bigintOf(seconds)
  if (value === undefined) return undefined
  return new Date(Number(value) * 1000).toISOString().slice(0, 10)
}

/** `UpdateRestrictionType` of MessageLib, the first byte of an `updateRestriction` payload. */
const RESTRICTION_MEMBER = 1
const RESTRICTION_FREEZE = 2
const RESTRICTION_UNFREEZE = 3

/** The `validUntil` that means a membership never expires, `type(uint32).max`. */
export const MEMBERSHIP_NEVER_EXPIRES = 4294967295n

/**
 * A membership set to end within this many seconds of the call is a removal: the management app removes an investor by
 * setting `validUntil` a minute ahead.
 */
const REMOVAL_WINDOW_SECONDS = 86400n

/** A restriction update read from its type and fields, whether it comes as a Hub payload or the indexer's decoding. */
export type RestrictionChange =
  | { type: 'member'; user: string | undefined; validUntil: bigint | undefined }
  | { type: 'freeze' | 'unfreeze'; user: string | undefined }
  | { type: 'unknown' }

/** Reads the packed `updateRestriction` payload: a type byte, the user as bytes32, and for a member a uint64. */
export function decodeRestrictionPayload(payload: unknown): RestrictionChange {
  const text = scalar(payload)
  if (!text || !/^0x[0-9a-fA-F]{66}/.test(text)) return { type: 'unknown' }
  const type = parseInt(text.slice(2, 4), 16)
  const user = `0x${text.slice(4, 68)}`
  if (type === RESTRICTION_MEMBER) {
    const end = text.slice(68, 84)
    const validUntil = /^[0-9a-fA-F]{16}$/.test(end) ? BigInt(`0x${end}`) : undefined
    return { type: 'member', user, validUntil }
  }
  if (type === RESTRICTION_FREEZE) return { type: 'freeze', user }
  if (type === RESTRICTION_UNFREEZE) return { type: 'unfreeze', user }
  return { type: 'unknown' }
}

/** Unix seconds as a whole bigint; a value in milliseconds is read as such, and anything else as missing. */
function unixSeconds(at: number | undefined): bigint | undefined {
  if (at === undefined || !Number.isFinite(at) || at < 0) return undefined
  return BigInt(Math.floor(at > 1e11 ? at / 1000 : at))
}

/**
 * One line for a restriction change and whether it grants access. A membership that ends within a day of `at` (the
 * call's time, unix seconds) is a removal. Without `at` a membership with an end reads as its end date and claims
 * neither side, since a removal is an end a minute ahead.
 */
export function describeRestriction(
  change: RestrictionChange,
  at: number | undefined,
  where?: string
): { line: string; grants: boolean | null } {
  if (change.type === 'unknown') return { line: line('Update restriction (unknown type)', where), grants: null }
  const who = shortAddress(change.user) ?? 'investor'
  if (change.type !== 'member') {
    return change.type === 'freeze'
      ? { line: line('Freeze investor', who, where), grants: false }
      : { line: line('Unfreeze investor', who, where), grants: true }
  }
  const until = change.validUntil
  // The indexer's decoding may leave the end out; then the line names the change without claiming a side.
  if (until === undefined) return { line: line('Update investor membership of', who, where), grants: null }
  if (until >= MEMBERSHIP_NEVER_EXPIRES) return { line: line('Add', who, 'as investor', where), grants: true }
  const now = unixSeconds(at)
  if (until === 0n || (now !== undefined && until <= now + REMOVAL_WINDOW_SECONDS)) {
    return { line: line('Remove', who, 'as investor', where), grants: false }
  }
  if (now === undefined) {
    return { line: line('Set membership of', who, 'to end', formatUnixDay(until), where), grants: null }
  }
  return { line: line('Add', who, 'as investor until', formatUnixDay(until), where), grants: true }
}

/** A contract by the name `contracts` gives it (keyed by lowercase address), with its short address; else the short address. */
export function contractLabel(contracts: Record<string, string> | undefined, address: unknown): string | undefined {
  const short = shortAddress(address)
  const text = scalar(address)
  const name = text ? contracts?.[text.substring(0, 42).toLowerCase()] : undefined
  return name && short ? `${name} (${short})` : short
}
