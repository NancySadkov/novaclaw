export type GenomeSegment = string[]

export const ROW_TAGS = ["mate", "reason", "you", "call", "tool", "note", "nolearn", "tooldef"] as const
export type RowTag = (typeof ROW_TAGS)[number]
export const INSERTED_TAGS: readonly RowTag[] = ["mate", "reason", "you", "call", "tool", "note", "nolearn"]
const BARE_ROWS: ReadonlySet<RowTag> = new Set(["nolearn"])
const TURN_TAGS: ReadonlySet<RowTag> = new Set(["mate", "you", "call", "tool"])

export type SystemMode = "shared" | "own" | "none"

export interface Row {
  readonly at: number
  readonly tag: RowTag
  readonly text: string
}

const rowTagOf = (raw: string): RowTag | undefined => {
  if (raw === "nolearn") return "nolearn"
  const colon = raw.indexOf(":")
  const tag = colon === -1 ? "" : raw.slice(0, colon)
  return (ROW_TAGS as readonly string[]).includes(tag) && !BARE_ROWS.has(tag as RowTag) ? (tag as RowTag) : undefined
}

export const isBare = (tag: RowTag) => BARE_ROWS.has(tag)

export const rowText = (tag: RowTag, text: string) => (isBare(tag) ? tag : `${tag}:${text}`)

export const rowsOf = (segment: readonly string[]): Row[] =>
  segment.flatMap((raw, at) => {
    const tag = rowTagOf(raw)
    return tag === undefined ? [] : [{ at, tag, text: isBare(tag) ? "" : raw.slice(tag.length + 1) }]
  })

export const valueOf = (segment: readonly string[], tag: "system" | "by" | "when" | "note" | "mate"): string | undefined => {
  const found = segment.find((raw) => raw.startsWith(`${tag}:`))
  return found === undefined ? undefined : found.slice(tag.length + 1)
}

export const systemModeOf = (segment: readonly string[]): SystemMode =>
  segment.includes("system_prompt") ? "shared" : valueOf(segment, "system") === undefined ? "none" : "own"

const without = (segment: string[], drop: (raw: string) => boolean) => {
  for (let index = segment.length - 1; index >= 0; index--) if (drop(segment[index]!)) segment.splice(index, 1)
}

export const setSystem = (segment: string[], mode: SystemMode, own = "") => {
  without(segment, (raw) => raw === "system_prompt" || raw.startsWith("system:"))
  if (mode === "shared") segment.unshift("system_prompt")
  if (mode === "own") segment.unshift(`system:${own}`)
}

export const setValue = (segment: string[], tag: "by" | "when", value: string | undefined) => {
  without(segment, (raw) => raw.startsWith(`${tag}:`))
  if (value !== undefined && value !== "") segment.unshift(`${tag}:${value}`)
}

export const setLiteral = (segment: string[], on: boolean) => {
  without(segment, (raw) => raw === "literal")
  if (on) segment.unshift("literal")
}

export const firstMateLine = (segment: readonly string[]) => {
  const text = (valueOf(segment, "mate") ?? "").trim()
  return text === "" ? undefined : text.split("\n")[0]!.slice(0, 140)
}

export const turnCount = (segment: readonly string[]) => rowsOf(segment).filter((row) => TURN_TAGS.has(row.tag)).length

export const blankSegment = (): GenomeSegment => ["system_prompt", "mate:", "you:"]
