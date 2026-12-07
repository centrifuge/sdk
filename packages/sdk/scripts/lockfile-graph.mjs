/**
 * The installed dependency graph of the mirrored workspace, read from a pnpm
 * v9 lockfile. `build-tree.mjs` uses it to keep only the overrides and build
 * approvals that apply to a package the tree installs, so names that only the
 * backend uses do not reach the public `pnpm-workspace.yaml`.
 *
 * Three sections are read: `importers` (each workspace package's direct
 * dependencies), `snapshots` (each resolved package's own dependencies) and
 * the keys of `packages`, which the mirror gate checks by name. A line in
 * `importers` or `snapshots` that does not have the expected shape throws, so
 * a lockfile format change fails the mirror instead of silently shrinking the
 * graph and dropping a security pin.
 */

const unquote = (text) => (/^'.*'$/.test(text) ? text.slice(1, -1).replace(/''/g, "'") : text)

/**
 * `name: value` at a given indentation, with an optionally quoted name. An unquoted name may hold a `:`
 * that is not followed by whitespace or the end of the line, as YAML allows: `foo@gh:1.0.0:` is the key
 * `foo@gh:1.0.0`, not `foo@gh`.
 */
function entry(line, indent) {
  const match = new RegExp(`^ {${indent}}('(?:[^']|'')+'|(?:[^\\s':]|:(?!\\s|$))+)\\s*:\\s*(.*)$`).exec(line)
  return match ? [unquote(match[1]), unquote(match[2].trim())] : null
}

/**
 * @returns {{ importers: Record<string, Record<string, string>>, devDependencies: Record<string, Set<string>>, snapshots: Record<string, Record<string, string>>, packages: string[], resolutions: Record<string, string> }}
 *   For each importer and snapshot key, its dependencies by name with their lockfile version reference;
 *   for each importer, which of those names are `devDependencies`; the keys of `packages`; and each
 *   package's `resolution` value as written.
 */
export function parseLockfile(text) {
  const lines = text.split('\n')
  if (!/^lockfileVersion: '?9\./.test(lines[0] ?? '')) throw new Error('pnpm-lock.yaml: expected lockfileVersion 9')
  const importers = {}
  const devDependencies = {}
  const snapshots = {}
  const packages = []
  const resolutions = {}
  let section = null
  let owner = null
  let field = null
  let dep = null
  lines.forEach((line, index) => {
    const where = `pnpm-lock.yaml line ${index + 1}`
    if (line.trim() === '') return
    const top = /^([A-Za-z]+):/.exec(line)
    if (top) {
      section = top[1]
      owner = field = dep = null
      return
    }
    if (section === 'importers') {
      const head = entry(line, 2)
      if (head) {
        owner = head[0]
        importers[owner] = {}
        devDependencies[owner] = new Set()
        field = dep = null
        return
      }
      const fieldLine = entry(line, 4)
      if (fieldLine) {
        field = ['dependencies', 'devDependencies', 'optionalDependencies'].includes(fieldLine[0]) ? fieldLine[0] : null
        dep = null
        return
      }
      if (!field) return
      const depLine = entry(line, 6)
      if (depLine) {
        dep = depLine[0]
        return
      }
      const version = entry(line, 8)
      if (version && version[0] === 'version') {
        if (!owner || !dep) throw new Error(`${where}: version outside a dependency`)
        importers[owner][dep] = version[1]
        if (field === 'devDependencies') devDependencies[owner].add(dep)
      } else if (!version) throw new Error(`${where}: unexpected importer line "${line.trim()}"`)
    } else if (section === 'snapshots') {
      const head = entry(line, 2)
      if (head) {
        owner = head[0]
        snapshots[owner] = {}
        field = null
        return
      }
      const fieldLine = entry(line, 4)
      if (fieldLine) {
        field = ['dependencies', 'optionalDependencies'].includes(fieldLine[0]) ? fieldLine[0] : null
        return
      }
      if (/^ {4}\S/.test(line)) throw new Error(`${where}: unexpected snapshot line "${line.trim()}"`)
      if (!field) return
      const depLine = entry(line, 6)
      if (!depLine || !owner) throw new Error(`${where}: unexpected snapshot dependency "${line.trim()}"`)
      snapshots[owner][depLine[0]] = depLine[1]
    } else if (section === 'packages') {
      if (/^ {4}/.test(line)) {
        const resolution = /^ {4}resolution:\s*(.*)$/.exec(line)
        if (resolution && owner) resolutions[owner] = resolution[1]
        return
      }
      const head = entry(line, 2)
      if (!head) throw new Error(`${where}: unexpected package line "${line.trim()}"`)
      owner = head[0]
      packages.push(owner)
    }
  })
  if (Object.keys(importers).length === 0) throw new Error('pnpm-lock.yaml: no importers')
  return { importers, devDependencies, snapshots, packages, resolutions }
}

/** The package name of a snapshot key or alias target: `@scope/name@1.0.0(peer@2)` gives `@scope/name`. */
export function nameOf(reference) {
  const at = reference.indexOf('@', reference.startsWith('@') ? 1 : 0)
  return at === -1 ? reference : reference.slice(0, at)
}

/** The package an override or build-approval key applies to: `a>b@1` and `b@1` both give `b`. */
export function overrideTarget(key) {
  return nameOf(key.split('>').pop())
}

/** The snapshot key a dependency resolves to, or null for a workspace link. */
function snapshotKey(name, version) {
  if (version.startsWith('link:') || version.startsWith('file:')) return null
  // An npm alias records the real package: `string-width-cjs: string-width@4.2.3`. A protocol
  // version (`gh:1.0.0(peer@2)`) has a colon before any `@` and is not an alias.
  const head = version.split('(')[0]
  const isAlias = /^(?:@[\w.-]+\/)?[\w.-]+@/.test(head) && !head.includes(':')
  return isAlias ? version : `${name}@${version}`
}

/**
 * Package names installed from the given importers, following `link:` only
 * into other importers listed in `roots`.
 *
 * @param {{ importers: Record<string, Record<string, string>>, snapshots: Record<string, Record<string, string>> }} lock
 * @param {Record<string, Set<string>>} roots importer path -> the dependency names the tree keeps there
 * @returns {Set<string>}
 */
export function installedPackages(lock, roots) {
  const names = new Set()
  const seen = new Set()
  const stack = []
  const visitImporter = (path) => {
    const deps = lock.importers[path]
    if (!deps) throw new Error(`pnpm-lock.yaml: no importer ${path}`)
    // A dependency the manifest keeps but the lockfile lacks means a stale lockfile, whose graph
    // would be missing packages and could drop an override the tree needs.
    for (const name of roots[path]) {
      if (!Object.hasOwn(deps, name)) throw new Error(`pnpm-lock.yaml is out of date: ${path} has no ${name}`)
    }
    for (const [name, version] of Object.entries(deps)) {
      if (!roots[path].has(name)) continue
      const linked = /^link:(.+)$/.exec(version)?.[1]
      if (linked) {
        const target = new URL(linked, `file:///${path}/`).pathname.slice(1)
        if (!Object.hasOwn(roots, target)) throw new Error(`${path} links ${name} outside the mirrored workspace`)
        continue
      }
      stack.push([name, version])
    }
  }
  for (const path of Object.keys(roots)) visitImporter(path)
  while (stack.length > 0) {
    const [name, version] = stack.pop()
    const key = snapshotKey(name, version)
    if (key === null || seen.has(key)) continue
    seen.add(key)
    names.add(nameOf(key))
    const deps = lock.snapshots[key]
    if (!deps) throw new Error(`pnpm-lock.yaml: no snapshot for ${key}`)
    for (const entryPair of Object.entries(deps)) stack.push(entryPair)
  }
  return names
}
