import { stripAnsi } from "./test-output"

export const EXCERPT_MAX = 220

const TS_DIAGNOSTIC = /\berror TS\d+\b/

export function failureExcerpt(output: string): string {
  const lines = stripAnsi(output)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
  const first = (predicate: (line: string) => boolean) => lines.findIndex(predicate)
  const tsIndex = first((line) => TS_DIAGNOSTIC.test(line))
  const errorIndex = first((line) => /^error[:\s]/i.test(line))
  const failIndex = first((line) => line.includes("(fail)"))
  const index = tsIndex !== -1 ? tsIndex : errorIndex !== -1 ? errorIndex : failIndex
  const pick = index === -1 ? (lines.at(-1) ?? "") : lines[index]!
  if (!pick) return ""
  const isDiagnostic = index !== -1 && index === tsIndex
  const tail = index !== -1 && !isDiagnostic ? lines.slice(index + 1, index + 3) : []
  const text = [pick, ...tail].join(" · ")
  return text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 3)}...` : text
}
