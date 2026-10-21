export * as JhExtract from "./extract"


export interface ExtractFailure {
  readonly reason: "no_json" | "unbalanced" | "invalid_json"
  readonly detail: string
  readonly position?: number
  readonly snippet?: string
  readonly cause?: string
}

export type ExtractResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: ExtractFailure }

interface ScanResult {
  readonly objects: ReadonlyArray<string>
  readonly sawOpenBrace: boolean
  readonly lastOpenIndex: number
}

function snippetAround(text: string, pos: number, radius = 80): string {
  const from = Math.max(0, pos - radius)
  const to = Math.min(text.length, pos + radius)
  const s = text.slice(from, to).replace(/\s+/g, " ").trim()
  return `${from > 0 ? "…" : ""}${s}${to < text.length ? "…" : ""}`
}

function invalidJsonFailure(candidate: string, error: string): ExtractFailure {
  const m = error.match(/position (\d+)/i)
  const position = m ? Number(m[1]) : undefined
  const lower = error.toLowerCase()
  const cause = lower.includes("unterminated string")
    ? 'an unescaped quote or newline inside a JSON string — escape them (\\" and \\n) and use forward slashes in paths'
    : lower.includes("escape")
      ? "an invalid backslash escape inside a JSON string — use forward slashes in paths, and write any literal backslash as \\\\"
      : lower.includes("eof") || lower.includes("end of") || lower.includes("unexpected end")
        ? "the reply looks TRUNCATED — emit a SHORTER object (fewer, higher-level steps)"
        : "malformed JSON — check for a missing comma, quote, or brace"
  return { reason: "invalid_json", detail: error, position, snippet: snippetAround(candidate, position ?? 0), cause }
}

function scanBalanced(s: string): ScanResult {
  const objects: string[] = []
  let sawOpenBrace = false
  let depth = 0
  let start = -1
  let inString = false
  let escape = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (escape) escape = false
      else if (ch === "\\") escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === "{") {
      sawOpenBrace = true
      if (depth === 0) start = i
      depth++
    } else if (ch === "}") {
      if (depth > 0) {
        depth--
        if (depth === 0 && start >= 0) {
          objects.push(s.slice(start, i + 1))
          start = -1
        }
      }
    }
  }
  return { objects, sawOpenBrace, lastOpenIndex: depth > 0 ? start : -1 }
}

function findFences(text: string): ReadonlyArray<string> {
  const parts = text.split("```")
  const fences: string[] = []
  for (let i = 1; i < parts.length; i += 2) fences.push(parts[i]!)
  return fences
}

function fixInvalidEscapes(s: string): string {
  const SENTINEL = "\x00"
  return s
    .replace(/\\\\/g, SENTINEL)
    .replace(/\\(?!["/bfnrtu])/g, "\\\\")
    .replaceAll(SENTINEL, "\\\\")
}

function tryParse(candidate: string): { ok: true; value: unknown } | { ok: false; error: string } {
  let lastError = ""
  const tryOne = (s: string): boolean | undefined => {
    try {
      value = JSON.parse(s)
      return true
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      return undefined
    }
  }
  let value: unknown
  if (tryOne(candidate)) return { ok: true, value }
  const noTrailingCommas = candidate.replace(/,(\s*[}\]])/g, "$1")
  if (noTrailingCommas !== candidate && tryOne(noTrailingCommas)) return { ok: true, value }
  const escaped = fixInvalidEscapes(noTrailingCommas)
  if (escaped !== noTrailingCommas && tryOne(escaped)) return { ok: true, value }
  return { ok: false, error: lastError }
}

export function extractJsonObject(text: string): ExtractResult {
  const fences = findFences(text)
  for (let i = fences.length - 1; i >= 0; i--) {
    const objects = scanBalanced(fences[i]!).objects
    if (objects.length > 0) {
      const candidate = objects[objects.length - 1]!
      const parsed = tryParse(candidate)
      return parsed.ok
        ? { ok: true, value: parsed.value }
        : { ok: false, failure: invalidJsonFailure(candidate, parsed.error) }
    }
  }

  const scan = scanBalanced(text)
  if (scan.objects.length > 0) {
    const candidate = scan.objects[scan.objects.length - 1]!
    const parsed = tryParse(candidate)
    return parsed.ok
      ? { ok: true, value: parsed.value }
      : { ok: false, failure: invalidJsonFailure(candidate, parsed.error) }
  }

  if (scan.sawOpenBrace) {
    return {
      ok: false,
      failure: {
        reason: "unbalanced",
        detail: "found an opening brace but no balanced object",
        position: scan.lastOpenIndex >= 0 ? scan.lastOpenIndex : undefined,
        snippet: snippetAround(text, text.length, 120), // the tail — where a truncated reply cut off
        cause:
          "the reply may be TRUNCATED — emit a SHORTER plan (fewer, higher-level steps), and make sure every { has a matching }",
      },
    }
  }
  return {
    ok: false,
    failure: {
      reason: "no_json",
      detail: "no JSON object found in model output",
      cause: "emit exactly ONE fenced ```json { … } ``` object and nothing after it",
    },
  }
}
