
const INVISIBLE = new RegExp(
  "[" +
    [
      "\\u061C", // Arabic letter mark
      "\\u200B-\\u200F", // zero-width space/joiners, LTR/RTL marks
      "\\u202A-\\u202E", // bidi embeddings and OVERRIDES
      "\\u2066-\\u2069", // bidi isolates
      "\\uFEFF", // BOM / zero-width no-break space
    ].join("") +
    "]",
  "g",
)

const CONTROL = new RegExp("[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029]", "g")

const CONTROL_KEEPING_BREAKS = new RegExp(
  "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u2028\\u2029]",
  "g",
)

export function authorText(value: string | undefined, max = 240): string {
  if (typeof value !== "string") return ""
  const flat = value.replace(INVISIBLE, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim()
  if (flat.length <= max) return flat
  return flat.slice(0, Math.max(0, max - 1)).trimEnd() + "…"
}

export const containsInvisible = (value: string | undefined): boolean =>
  typeof value === "string" && new RegExp(INVISIBLE.source).test(value)

export function authorBody(value: string | undefined, maxChars = 200_000): string {
  if (typeof value !== "string") return ""
  const clean = value.replace(INVISIBLE, "").replace(/\r\n?/g, "\n").replace(CONTROL_KEEPING_BREAKS, "")
  return clean.length <= maxChars ? clean : clean.slice(0, maxChars) + "\n…"
}
