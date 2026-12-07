/**
 * How `verify-publish-artifact.mjs` installs the artifact's dependency graph.
 *
 * That install runs in CI jobs that hold a package-read token, and the graph
 * it fetches is then imported and typechecked. So it resolves the versions
 * this workspace's lockfile already resolved, takes nothing newer than the
 * workspace's release-age quarantine, runs no lifecycle script, and sees no
 * token.
 */

import { nameOf, parseLockfile } from './lockfile-graph.mjs'
import { parseWorkspaceYaml } from './workspace-yaml.mjs'

const REGISTRY_VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/

/** `name -> versions` for every registry package in the lockfile's `packages` section. */
function lockedVersions(lock, exclude = []) {
  const versions = new Map()
  for (const key of lock.packages) {
    const name = nameOf(key)
    const version = key.slice(name.length + 1)
    if (exclude.includes(name) || !REGISTRY_VERSION.test(version)) continue
    if (!versions.has(name)) versions.set(name, new Set())
    versions.get(name).add(version)
  }
  return versions
}

/**
 * `name -> version` for every package the lockfile resolves to exactly one
 * version. A name resolved to several versions is pinned per edge by
 * `lockfileOverrides`.
 */
export function lockfilePins(lockText, exclude = []) {
  return pinsOf(lockedVersions(parseLockfile(lockText), exclude))
}

function pinsOf(versions) {
  const pins = {}
  for (const [name, set] of [...versions].sort(([a], [b]) => a.localeCompare(b))) {
    if (set.size === 1) pins[name] = [...set][0]
  }
  return pins
}

/**
 * `lockfilePins` plus nested overrides for the names it cannot pin flat: for
 * every lockfile package (and the `packages/sdk` importer) that depends on a
 * name resolved to several versions, the version that edge resolved to. A
 * parent pinned flat keeps its own version under `"."`.
 */
export function lockfileOverrides(lockText, exclude = []) {
  const lock = parseLockfile(lockText)
  const versions = lockedVersions(lock, exclude)
  const flat = pinsOf(versions)
  const multi = new Set([...versions].filter(([, set]) => set.size > 1).map(([name]) => name))
  const overrides = { ...flat }
  const nest = (parentName, parentVersion, child, version) => {
    const key = parentVersion === null || Object.hasOwn(flat, parentName) ? parentName : `${parentName}@${parentVersion}`
    if (typeof overrides[key] === 'string') overrides[key] = { '.': overrides[key] }
    overrides[key] ??= {}
    overrides[key][child] = version
  }
  for (const { parent, child, version } of dependencyEdges(lock)) {
    if (!multi.has(child)) continue
    if (parent === null) nest('@centrifuge/sdk', null, child, version)
    else if (!exclude.includes(parent.name)) nest(parent.name, parent.version, child, version)
  }
  return overrides
}

/**
 * The `packages/sdk` importer's runtime edges (parent `null`) and every
 * snapshot's, each with the registry version it resolved to, peer suffixes dropped.
 */
function* dependencyEdges(lock) {
  const sdk = lock.importers['packages/sdk'] ?? {}
  const dev = lock.devDependencies['packages/sdk'] ?? new Set()
  for (const [child, reference] of Object.entries(sdk)) {
    const version = reference.split('(')[0]
    if (!dev.has(child) && /^\d/.test(version)) yield { parent: null, child, version }
  }
  for (const [key, deps] of Object.entries(lock.snapshots)) {
    const name = nameOf(key)
    const parent = { name, version: key.slice(name.length + 1).split('(')[0] }
    for (const [child, reference] of Object.entries(deps)) {
      const version = reference.split('(')[0]
      if (/^\d/.test(version)) yield { parent, child, version }
    }
  }
}

/**
 * Installed packages (from npm's `package-lock.json`) at a version the
 * workspace lockfile does not have. Names the lockfile does not know at all,
 * and `exclude`d ones, are not compared.
 */
export function unlockedVersions(lockText, npmLock, exclude = []) {
  const known = lockedVersions(parseLockfile(lockText), exclude)
  const out = []
  for (const [path, entry] of Object.entries(npmLock.packages ?? {})) {
    const name = path.replace(/^.*node_modules\//, '')
    if (!path || !known.has(name) || !entry.version) continue
    if (!known.get(name).has(entry.version)) out.push(`${name}@${entry.version}`)
  }
  return [...new Set(out)].sort()
}

/**
 * The workspace's `minimumReleaseAge` (minutes) as an absolute cutoff for `npm install --before`. Parsed, not matched:
 * the mirror writes the public workspace file with quoted keys.
 */
export function releaseAgeCutoff(workspaceText, now = new Date()) {
  const minutes = parseWorkspaceYaml(workspaceText).minimumReleaseAge
  if (!/^\d+$/.test(String(minutes ?? '')) || Number(minutes) <= 0) {
    throw new Error('pnpm-workspace.yaml: no minimumReleaseAge, so the install has no release-age cutoff')
  }
  return new Date(now.getTime() - Number(minutes) * 60_000)
}

/**
 * The parent environment without credentials or inherited npm/pnpm config:
 * any `*TOKEN*` or `*AUTH*` variable and every `npm_config_*` (pnpm exports
 * its settings, registry auth included, under that prefix to scripts).
 */
export function credentialFreeEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !/TOKEN|AUTH|^npm_config_/i.test(key))
  )
}
