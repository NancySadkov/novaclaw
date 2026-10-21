
import { isRecord, repairToolJson } from "../shared"
import { escapeRegExp } from "@novaclaw/schema/text"

const FUZZY_CUTOFF = 0.85

export interface RecoveredCall {
  readonly name: string
  readonly arguments: string
}


export function resolveToolName(raw: string, names: ReadonlyArray<string>): string | undefined {
  const scrubbed = scrubName(raw)
  if (names.includes(scrubbed)) return scrubbed
  const insensitive = names.find((name) => name.toLowerCase() === scrubbed.toLowerCase())
  if (insensitive) return insensitive
  if (/^tool[_-]/i.test(scrubbed)) {
    const stripped = resolveToolName(scrubbed.replace(/^tool[_-]/i, ""), names)
    if (stripped) return stripped
  }
  return closestName(scrubbed, names)
}

export function scrubName(raw: string): string {
  return raw
    .split("<|")[0]
    .replace(/<[^>]*>/g, "")
    .trim()
}

function closestName(name: string, names: ReadonlyArray<string>): string | undefined {
  const lower = name.toLowerCase()
  let best: string | undefined
  let bestScore = 0
  for (const candidate of names) {
    const score = ratio(lower, candidate.toLowerCase())
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return bestScore >= FUZZY_CUTOFF ? best : undefined
}

function ratio(a: string, b: string): number {
  if (a === b) return 1
  if (a.length === 0 || b.length === 0) return 0
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length)
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = current
    }
  }
  return row[b.length]
}


const tolerantJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    /* fall through to repair */
  }
  try {
    return JSON.parse(repairToolJson(raw))
  } catch {
    return undefined
  }
}

function normalizeArgs(obj: Record<string, unknown>): string {
  const args = obj["arguments"]
  if (isRecord(args)) return JSON.stringify(args)
  const parameters = obj["parameters"]
  if (isRecord(parameters)) return JSON.stringify(parameters)
  const flat: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (key === "name" || key === "arguments" || key === "parameters") continue
    flat[key] = value
  }
  return JSON.stringify(flat)
}

function recoverHermes(text: string, names: ReadonlyArray<string>): RecoveredCall[] {
  const out: RecoveredCall[] = []
  const block = /<tool_call>\s*([\s\S]*?)(?:<\/tool_call>|$)/g
  let match: RegExpExecArray | null
  while ((match = block.exec(text))) {
    const segment = match[1]
    const open = segment.indexOf("{")
    if (open < 0) continue
    const close = segment.lastIndexOf("}")
    const obj = tolerantJson(close > open ? segment.slice(open, close + 1) : segment.slice(open))
    if (!isRecord(obj) || typeof obj["name"] !== "string") continue
    const name = resolveToolName(obj["name"], names)
    if (!name) continue
    out.push({ name, arguments: normalizeArgs(obj) })
  }
  return out
}

function recoverBareJson(text: string, names: ReadonlyArray<string>): RecoveredCall[] {
  if (!text.includes('"name"')) return []
  const trimmed = text.trim()
  const wholeIsJson = trimmed.startsWith("{") || trimmed.startsWith("[")
  const out: RecoveredCall[] = []
  for (const parsed of scanTopLevelJson(text)) {
    const items = Array.isArray(parsed) ? parsed : isRecord(parsed) ? [parsed] : []
    for (const item of items) {
      if (!isRecord(item) || typeof item["name"] !== "string") continue
      const name = resolveToolName(item["name"], names)
      if (!name) continue
      if (!wholeIsJson && !isRecord(item["arguments"]) && !isRecord(item["parameters"])) continue
      out.push({ name, arguments: normalizeArgs(item) })
    }
  }
  return out
}

function scanTopLevelJson(text: string): unknown[] {
  const out: unknown[] = []
  let i = 0
  while (i < text.length) {
    while (i < text.length && text[i] !== "{" && text[i] !== "[") i++
    if (i >= text.length) break
    const open = text[i]!
    const close = open === "{" ? "}" : "]"
    let depth = 0
    let inString = false
    let escaped = false
    let end = i
    for (; end < text.length; end++) {
      const char = text[end]!
      if (escaped) {
        escaped = false
        continue
      }
      if (char === "\\") {
        escaped = true
        continue
      }
      if (char === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (char === open) depth++
      else if (char === close) {
        depth--
        if (depth === 0) {
          end++
          break
        }
      }
    }
    const parsed = tolerantJson(text.slice(i, end))
    if (parsed !== undefined) out.push(parsed)
    i = end
  }
  return out
}


export function splitInvocationName(
  name: string,
  rawArguments: string,
): { readonly name: string; readonly arguments: string } | undefined {
  const args = (rawArguments ?? "").trim()
  if (args !== "" && args !== "{}") return undefined
  const match = /^\s*([A-Za-z_][\w.-]*)\s*\(([\s\S]*)\)\s*$/.exec(name)
  if (!match) return undefined
  const inner = match[2]!.trim()
  const parsed = inner === "" ? {} : parseFirstWinsObject(inner)
  return { name: match[1]!, arguments: isRecord(parsed) ? normalizeArgs(parsed) : "{}" }
}

function scanStringEnd(text: string, start: number): number | undefined {
  let escaped = false
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (char === "\\") {
      escaped = true
      continue
    }
    if (char === '"') return i + 1
  }
  return undefined
}

function scanValueEnd(text: string, start: number): number | undefined {
  const first = text[start]
  if (first === undefined) return undefined
  if (first === '"') return scanStringEnd(text, start)
  if (first === "{" || first === "[") {
    const close = first === "{" ? "}" : "]"
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < text.length; i++) {
      const char = text[i]!
      if (escaped) {
        escaped = false
        continue
      }
      if (char === "\\") {
        escaped = true
        continue
      }
      if (char === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (char === first) depth++
      else if (char === close) {
        depth--
        if (depth === 0) return i + 1
      }
    }
    return undefined
  }
  for (let i = start; i < text.length; i++) {
    const char = text[i]!
    if (char === "," || char === "}") return i
  }
  return undefined
}

function parseFirstWinsObject(raw: string): unknown {
  const text = raw.trim()
  const end = text.length - 1
  if (!text.startsWith("{") || !text.endsWith("}")) return tolerantJson(text)
  const out: Record<string, unknown> = {}
  let i = 1
  while (i < end) {
    while (i < end && /[\s,]/.test(text[i]!)) i++
    if (i >= end || text[i] !== '"') return tolerantJson(text)
    const keyEnd = scanStringEnd(text, i)
    if (keyEnd === undefined) return tolerantJson(text)
    const key = tolerantJson(text.slice(i, keyEnd))
    if (typeof key !== "string") return tolerantJson(text)
    i = keyEnd
    while (i < end && /\s/.test(text[i]!)) i++
    if (text[i] !== ":") return tolerantJson(text)
    i++
    while (i < end && /\s/.test(text[i]!)) i++
    const valueEnd = scanValueEnd(text, i)
    if (valueEnd === undefined) return tolerantJson(text)
    if (!(key in out)) out[key] = tolerantJson(text.slice(i, valueEnd))
    i = valueEnd
  }
  return out
}

function recoverXml(text: string, names: ReadonlyArray<string>): RecoveredCall[] {
  const opening = /<\|?(?:function=)?([A-Za-z_][\w\-.]*)\s*>/g
  let match: RegExpExecArray | null
  while ((match = opening.exec(text))) {
    const raw = match[1]
    const name = resolveToolName(raw, names)
    if (!name) continue
    let body = text.slice(match.index + match[0].length)
    const viaFunction = match[0].includes("function=")
    const closing = new RegExp(`</\\|?${viaFunction ? "function" : escapeRegExp(raw)}\\s*>`).exec(body)
    if (closing) body = body.slice(0, closing.index)
    const args: Record<string, string> = {}
    let pm: RegExpExecArray | null
    const paramEq = /<\|?parameter=([A-Za-z_][\w\-.]*)\s*>([\s\S]*?)(?:<\/\|?parameter\s*>|$)/g
    while ((pm = paramEq.exec(body))) args[pm[1]] = pm[2].trim()
    if (Object.keys(args).length === 0) {
      const param = /<\|?([A-Za-z_][\w\-.]*)\s*>([\s\S]*?)<\/\|?\1\s*>/g
      while ((pm = param.exec(body))) args[pm[1]] = pm[2].trim()
    }
    if (Object.keys(args).length === 0) {
      const sloppy = /<([A-Za-z_][\w\-.]*)\s*>([\s\S]*?)<\/[A-Za-z_][\w\-.]*\s*>/g
      while ((pm = sloppy.exec(body))) args[pm[1]] = pm[2].trim()
    }
    if (Object.keys(args).length === 0) continue
    return [{ name, arguments: JSON.stringify(args) }]
  }
  return []
}

function recoverCallSyntax(text: string, names: ReadonlyArray<string>): RecoveredCall[] {
  const call = /\b([A-Za-z_][\w\-.]*)\s*\(\s*([^()]*?)\s*\)/g
  let match: RegExpExecArray | null
  while ((match = call.exec(text))) {
    const name = resolveToolName(match[1], names)
    if (!name) continue
    const inner = match[2]
    if (!inner.trim()) continue
    const pair = /([A-Za-z_][\w\-.]*)\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g
    const args: Record<string, string> = {}
    let pm: RegExpExecArray | null
    while ((pm = pair.exec(inner))) {
      const quoted = pm[2]
      args[pm[1]] = quoted.slice(1, -1).replace(/\\(.)/g, "$1")
    }
    if (Object.keys(args).length === 0) continue
    const leftover = inner.replace(pair, "").replace(/[,\s]/g, "")
    if (leftover.length > 0) continue
    return [{ name, arguments: JSON.stringify(args) }]
  }
  return []
}

function dedupeCalls(calls: RecoveredCall[]): RecoveredCall[] {
  const seen = new Set<string>()
  return calls.filter((call) => {
    const key = `${call.name}\x00${call.arguments}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function recoverToolCallsFromText(text: string, names: ReadonlyArray<string>): RecoveredCall[] {
  if (names.length === 0 || !text) return []
  const cleaned = text.replace(/<\|mask_[a-z]+\|>/g, " ")
  const hermes = recoverHermes(cleaned, names)
  if (hermes.length > 0) return dedupeCalls(hermes)
  const bare = recoverBareJson(cleaned, names)
  if (bare.length > 0) return dedupeCalls(bare)
  const xml = recoverXml(cleaned, names)
  if (xml.length > 0) return dedupeCalls(xml)
  return dedupeCalls(recoverCallSyntax(cleaned, names))
}
