
export interface MathSpan {
  readonly start: number
  readonly end: number
  readonly body: string
  readonly display: boolean
}

const MATHY = /[\\^_{}=<>+/]|\\[a-zA-Z]+|\b[a-zA-Z]\s*[\^_]|\d\s*[×·]/

const PRICEY = /^\s*\d[\d,. ]*\s*(?:and|to|or|-|–|—)?[\d,. ]*\s*$/i

export function looksLikeInlineMath(body: string): boolean {
  if (body.trim() === "") return false
  if (/\n\s*\n/.test(body)) return false
  if (PRICEY.test(body)) return false
  const hasCommand = /\\[a-zA-Z]+/.test(body)
  if (!hasCommand && /^\s|\s$/.test(body)) return false
  return MATHY.test(body)
}

export function findMathSpans(source: string): MathSpan[] {
  const spans: MathSpan[] = []
  let i = 0
  const n = source.length
  const atLineStart = (index: number) => index === 0 || source[index - 1] === "\n"

  while (i < n) {
    const ch = source[i]!

    if ((ch === "`" || ch === "~") && atLineStart(i) && source.startsWith(ch.repeat(3), i)) {
      let fence = 0
      while (source[i + fence] === ch) fence++
      const marker = ch.repeat(fence)
      let close = i + fence
      for (;;) {
        close = source.indexOf(marker, close)
        if (close === -1) return spans
        if (atLineStart(close)) break
        close += marker.length
      }
      i = close + marker.length
      continue
    }

    if (ch === "`") {
      let ticks = 0
      while (source[i + ticks] === "`") ticks++
      const marker = "`".repeat(ticks)
      const close = source.indexOf(marker, i + ticks)
      if (close === -1) {
        i += ticks
        continue
      }
      i = close + ticks
      continue
    }

    if (ch === "\\") {
      const next = source[i + 1]
      if (next === "$") {
        i += 2
        continue
      }
      if (next === "[") {
        const close = source.indexOf("\\]", i + 2)
        if (close !== -1) {
          spans.push({ start: i, end: close + 2, body: source.slice(i + 2, close), display: true })
          i = close + 2
          continue
        }
      }
      if (next === "(") {
        const close = source.indexOf("\\)", i + 2)
        if (close !== -1) {
          spans.push({ start: i, end: close + 2, body: source.slice(i + 2, close), display: false })
          i = close + 2
          continue
        }
      }
      if (source.startsWith("\\begin{", i)) {
        const nameEnd = source.indexOf("}", i + 7)
        if (nameEnd !== -1) {
          const env = source.slice(i + 7, nameEnd)
          if (DISPLAY_ENVIRONMENTS.has(env.replace(/\*$/, ""))) {
            const closer = `\\end{${env}}`
            const close = source.indexOf(closer, nameEnd)
            if (close !== -1) {
              const end = close + closer.length
              spans.push({ start: i, end, body: source.slice(i, end), display: true })
              i = end
              continue
            }
          }
        }
      }
      i += 2
      continue
    }

    if (ch === "$" && source[i + 1] === "$") {
      const close = source.indexOf("$$", i + 2)
      if (close !== -1) {
        spans.push({ start: i, end: close + 2, body: source.slice(i + 2, close), display: true })
        i = close + 2
        continue
      }
      i += 2
      continue
    }

    if (ch === "$") {
      let close = i + 1
      for (;;) {
        close = source.indexOf("$", close)
        if (close === -1) break
        if (source[close - 1] === "\\") {
          close += 1
          continue
        }
        break
      }
      if (close === -1) {
        i += 1
        continue
      }
      const body = source.slice(i + 1, close)
      if (looksLikeInlineMath(body)) {
        spans.push({ start: i, end: close + 1, body, display: false })
        i = close + 1
        continue
      }
      i += 1
      continue
    }

    i += 1
  }
  return spans
}

const DISPLAY_ENVIRONMENTS = new Set([
  "equation",
  "align",
  "aligned",
  "alignat",
  "gather",
  "gathered",
  "split",
  "multline",
  "cases",
  "array",
  "matrix",
  "pmatrix",
  "bmatrix",
  "Bmatrix",
  "vmatrix",
  "Vmatrix",
])

const UNICODE_TO_TEX: ReadonlyArray<readonly [RegExp, string]> = [
  [/[‘’]/g, "'"],
  [/[“”]/g, '"'],
  [/−/g, "-"],
  [/×/g, "\\times "],
  [/÷/g, "\\div "],
  [/≤/g, "\\leq "],
  [/≥/g, "\\geq "],
  [/≠/g, "\\neq "],
  [/≈/g, "\\approx "],
  [/±/g, "\\pm "],
  [/∞/g, "\\infty "],
  [/→/g, "\\to "],
  [/⇒/g, "\\Rightarrow "],
  [/∑/g, "\\sum "],
  [/∏/g, "\\prod "],
  [/∫/g, "\\int "],
  [/√/g, "\\sqrt "],
  [/…/g, "\\ldots "],
  [/·/g, "\\cdot "],
]

function countUnescaped(text: string, char: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++
      continue
    }
    if (text[i] === char) count++
  }
  return count
}

export function repairLatex(body: string): string[] {
  const candidates: string[] = []
  const push = (value: string) => {
    const trimmed = value.trim()
    if (trimmed !== "" && !candidates.includes(trimmed)) candidates.push(trimmed)
  }

  let step = body
  for (const [pattern, replacement] of UNICODE_TO_TEX) step = step.replace(pattern, replacement)
  push(step)

  step = step.replace(/(^|[^\\])%/g, "$1\\%")
  push(step)

  const lefts = (step.match(/\\left(?![a-zA-Z])/g) ?? []).length
  const rights = (step.match(/\\right(?![a-zA-Z])/g) ?? []).length
  if (lefts !== rights) {
    push(step.replace(/\\left(?![a-zA-Z])/g, "").replace(/\\right(?![a-zA-Z])/g, ""))
    step = step.replace(/\\left(?![a-zA-Z])/g, "").replace(/\\right(?![a-zA-Z])/g, "")
  }

  const open = countUnescaped(step, "{")
  const close = countUnescaped(step, "}")
  if (open > close) push(step + "}".repeat(open - close))
  else if (close > open) push("{".repeat(close - open) + step)

  return candidates
}

export type MathRender =
  | { readonly ok: true; readonly html: string; readonly repaired: boolean }
  /** Nothing parsed. The caller must show `text` as ordinary prose — never an error box. */
  | { readonly ok: false; readonly text: string }

export type KatexRenderer = (tex: string, options: { displayMode: boolean; throwOnError: boolean }) => string

export function render(body: string, options: { display: boolean; katex: KatexRenderer }): MathRender {
  const candidates = repairLatex(body)
  for (let index = 0; index < candidates.length; index++) {
    try {
      const html = candidates[index]!
      return {
        ok: true,
        html: options.katex(html, { displayMode: options.display, throwOnError: true }),
        repaired: index > 0,
      }
    } catch {
      // Next rung.
    }
  }
  return { ok: false, text: body }
}
