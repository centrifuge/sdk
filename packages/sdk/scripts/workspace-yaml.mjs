/**
 * Reads and writes the subset of YAML that `pnpm-workspace.yaml` uses here:
 * nested block mappings, block sequences of scalars, and scalars that are
 * plain, single-quoted or double-quoted. Comments are dropped on read.
 *
 * Anything outside that subset (flow collections, anchors, block scalars,
 * tabs, several documents) throws rather than being guessed at: the mirror
 * must fail closed, and a wrong guess about a workspace setting is a silent
 * change to how the public repo installs.
 */

const UNSUPPORTED_VALUE_START = /^[[{&*|>!%@`]/

/** Removes a trailing comment that sits outside quotes. */
function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i)
    }
  }
  return line
}

function parseScalar(raw, where) {
  const text = raw.trim()
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2) throw new Error(`${where}: unterminated double-quoted scalar`)
    return JSON.parse(text)
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) throw new Error(`${where}: unterminated single-quoted scalar`)
    return text.slice(1, -1).replace(/''/g, "'")
  }
  if (UNSUPPORTED_VALUE_START.test(text)) throw new Error(`${where}: unsupported YAML value "${text}"`)
  if (text === 'true') return true
  if (text === 'false') return false
  if (text === 'null' || text === '~') return null
  if (/^-?\d+$/.test(text)) return Number(text)
  return text
}

/** Splits `key: value` at the first colon outside quotes. */
function splitKey(content, where) {
  let quote = null
  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === ':' && (i === content.length - 1 || content[i + 1] === ' ')) {
      return [parseScalar(content.slice(0, i), where), content.slice(i + 1).trim()]
    }
  }
  throw new Error(`${where}: expected "key: value", got "${content}"`)
}

/** @returns {Record<string, unknown>} */
export function parseWorkspaceYaml(text) {
  const lines = []
  text.split('\n').forEach((raw, index) => {
    const where = `pnpm-workspace.yaml line ${index + 1}`
    if (raw.includes('\t')) throw new Error(`${where}: tabs are not supported`)
    const stripped = stripComment(raw).replace(/\s+$/, '')
    if (stripped.trim() === '') return
    if (/^(---|\.\.\.)\s*$/.test(stripped)) throw new Error(`${where}: several documents are not supported`)
    lines.push({ indent: stripped.length - stripped.trimStart().length, content: stripped.trim(), where })
  })

  let pos = 0
  function parseBlock(indent) {
    const first = lines[pos]
    if (first.content.startsWith('- ') || first.content === '-') {
      const list = []
      while (pos < lines.length && lines[pos].indent === indent && lines[pos].content.startsWith('-')) {
        const { content, where } = lines[pos]
        const value = content.slice(1).trim()
        if (value === '' || /^[^"']*:( |$)/.test(value))
          throw new Error(`${where}: nested sequence items are not supported`)
        list.push(parseScalar(value, where))
        pos++
      }
      return list
    }
    const map = {}
    while (pos < lines.length && lines[pos].indent === indent) {
      const { content, where } = lines[pos]
      if (content.startsWith('-')) throw new Error(`${where}: a sequence item where a mapping key was expected`)
      const [key, rest] = splitKey(content, where)
      if (Object.hasOwn(map, key)) throw new Error(`${where}: duplicate key "${key}"`)
      pos++
      if (rest !== '') {
        map[key] = parseScalar(rest, where)
        continue
      }
      const next = lines[pos]
      if (next && next.indent > indent) map[key] = parseBlock(next.indent)
      else if (next && next.indent === indent && next.content.startsWith('-')) map[key] = parseBlock(indent)
      else map[key] = null
    }
    if (pos < lines.length && lines[pos].indent > indent) {
      throw new Error(`${lines[pos].where}: unexpected indentation`)
    }
    return map
  }

  if (lines.length === 0) return {}
  if (lines[0].indent !== 0) throw new Error(`${lines[0].where}: the document must start at column 0`)
  const result = parseBlock(0)
  if (pos < lines.length) throw new Error(`${lines[pos].where}: unexpected content`)
  if (Array.isArray(result)) throw new Error('pnpm-workspace.yaml: the top level must be a mapping')
  return result
}

function emitScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (value === null) return 'null'
  return JSON.stringify(String(value))
}

/** Writes nested mappings and sequences of scalars; keys and strings are double-quoted. */
export function stringifyWorkspaceYaml(value, header = '') {
  const out = []
  if (header) for (const line of header.split('\n')) out.push(line ? `# ${line}` : '#')
  const emit = (node, indent) => {
    const pad = ' '.repeat(indent)
    for (const [key, child] of Object.entries(node)) {
      if (Array.isArray(child)) {
        out.push(`${pad}${emitScalar(key)}:`)
        for (const item of child) {
          if (item !== null && typeof item === 'object')
            throw new Error(`"${key}": only scalars are supported in sequences`)
          out.push(`${pad}  - ${emitScalar(item)}`)
        }
      } else if (child !== null && typeof child === 'object') {
        out.push(`${pad}${emitScalar(key)}:`)
        emit(child, indent + 2)
      } else {
        out.push(`${pad}${emitScalar(key)}: ${emitScalar(child)}`)
      }
    }
  }
  emit(value, 0)
  return `${out.join('\n')}\n`
}
