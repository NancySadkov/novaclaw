import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"


type Interpolation = {
  readonly expression: string
  readonly line: number
  readonly insideQuotes: boolean
  readonly html: boolean
}

function marks(source: string, at: number): boolean {
  const char = source[at]
  return char === "<" || char === ">" || (char === "=" && source[at + 1] === '"')
}

export function scanInterpolations(source: string): Interpolation[] {
  const found: Interpolation[] = []
  let index = 0
  let previous = ""

  const lineOf = (at: number) => {
    let count = 1
    for (let i = 0; i < at; i += 1) if (source[i] === "\n") count += 1
    return count
  }

  const template = (start: number): number => {
    let i = start
    let quotes = 0
    let apostrophes = 0
    let markup = false
    const pending: { expression: string; at: number; insideQuotes: boolean }[] = []
    while (i < source.length) {
      const char = source[i]
      if (char === "\\") {
        i += 2
        continue
      }
      if (char === "`") {
        for (const item of pending)
          found.push({
            expression: item.expression,
            line: lineOf(item.at),
            insideQuotes: item.insideQuotes,
            html: markup,
          })
        return i + 1
      }
      if (marks(source, i)) markup = true
      if (char === '"') quotes += 1
      if (char === "'") apostrophes += 1
      if (char === "$" && source[i + 1] === "{") {
        const open = i + 2
        let depth = 1
        let j = open
        while (j < source.length && depth > 0) {
          if (source[j] === "{") depth += 1
          else if (source[j] === "}") depth -= 1
          else if (source[j] === "`") j = template(j + 1) - 1
          j += 1
        }
        pending.push({
          expression: source.slice(open, j - 1).trim(),
          at: open,
          insideQuotes: quotes % 2 === 1 || apostrophes % 2 === 1,
        })
        i = j
        continue
      }
      i += 1
    }
    return i
  }

  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1
      continue
    }
    if (char === "/" && next === "*") {
      index += 2
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      const quote = char
      index += 1
      while (index < source.length && source[index] !== quote) index += source[index] === "\\" ? 2 : 1
      index += 1
      previous = quote
      continue
    }
    if (char === "/" && REGEX_MAY_START.has(previous)) {
      index += 1
      let inClass = false
      while (index < source.length) {
        const at = source[index]
        if (at === "\\") index += 2
        else if (at === "[") ((inClass = true), (index += 1))
        else if (at === "]") ((inClass = false), (index += 1))
        else if (at === "/" && !inClass) break
        else index += 1
      }
      index += 1
      previous = "/"
      continue
    }
    if (char === "`") {
      index = template(index + 1)
      previous = "`"
      continue
    }
    if (!/\s/.test(char)) previous = char
    index += 1
  }
  return found
}

const REGEX_MAY_START = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "*", "%"])

const ESCAPERS = ["escapeAttribute(", "escapeHtml("]

const ALLOWED_RAW: Record<string, string> = {
  "symbol(name as keyof typeof icons)":
    "the key of `icons`, a literal table in this module; the sprite is built from it and nothing else",
  "icon.viewBox": "a value of that same literal table",
  themeId:
    "a shipped theme id, and the string is CSS assigned to `style.textContent` — not markup. " +
    "It is still the weakest entry here: `applyTheme` takes the id from its caller.",
}

const offenders = (source: string, file: string) =>
  scanInterpolations(source)
    .filter((item) => item.html && item.insideQuotes)
    .filter((item) => !ESCAPERS.some((escaper) => item.expression.startsWith(escaper)))
    .filter((item) => ALLOWED_RAW[item.expression] === undefined)
    .map((item) => `${file}:${item.line}  \${${item.expression}}`)

const UI_SRC = join(import.meta.dir, "..")

function sources(directory: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) {
      out.push(...sources(path))
      continue
    }
    if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue
    out.push(path)
  }
  return out
}

describe("no renderer interpolates a raw value into an attribute it opened", () => {
  test("the scanner reports the defect this rule exists for", () => {
    const defect =
      'const x = () => `<a href="${href}"${titleAttr} class="external-link" ' +
      'target="_blank" rel="noopener noreferrer">${text}</a>`'
    expect(offenders(defect, "fixture")).toEqual(["fixture:1  ${href}"])
  })

  test("the scanner passes the shape that replaced it, and is not blinded by comments or URLs", () => {
    const fixed = [
      '// href="${href}" is what this used to say, and a regex over source would count this line.',
      '/* `<img src="${src}">` in a block comment is prose too. */',
      'const url = "https://example.com/a?b=1"',
      'const x = () => `<a${attr("href", href)}${attr("title", title)} class="external-link">${text}</a>`',
      'const attr = (name: string, value: string) => ` ${name}="${escapeAttribute(value)}"`',
    ].join("\n")
    expect(offenders(fixed, "fixture")).toEqual([])
  })

  test("🔴 every attribute built anywhere in this package goes through the escaper", () => {
    const flagged = sources(UI_SRC).flatMap((path) => offenders(readFileSync(path, "utf8"), path))
    expect(flagged).toEqual([])
  })

  test("no exemption outlives the code it excuses", () => {
    const live = new Set(
      sources(UI_SRC)
        .flatMap((path) => scanInterpolations(readFileSync(path, "utf8")))
        .filter((item) => item.html && item.insideQuotes)
        .map((item) => item.expression),
    )
    expect(Object.keys(ALLOWED_RAW).filter((expression) => !live.has(expression))).toEqual([])
  })

  test("the rule is measuring the file it claims to — the renderers are reached and non-empty", () => {
    const renderer = readFileSync(join(import.meta.dir, "marked.tsx"), "utf8")
    const interpolations = scanInterpolations(renderer).filter((item) => item.html)
    expect(interpolations.length).toBeGreaterThan(4)
  })
})
