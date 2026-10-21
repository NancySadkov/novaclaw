export * as ComputerLedger from "./ledger"

import type { ComputerProposal } from "./proposal"



export interface Entry {
  readonly n: number
  readonly observation: string
  readonly action: string
  readonly expect: string
  readonly verdict: string
  readonly checkpoint: string
}

export const FIELD_LIMIT = {
  observation: 52,
  action: 28,
  expect: 56,
  verdict: 28,
  checkpoint: 10,
} as const

const SEPARATOR = " · "

const SEPARATOR_CHAR = /·/g

const SEPARATOR_REPLACEMENT = "-"

export const LINE_CHAR_CEILING = 80

export const LINE_TOKEN_CEILING = 20

export const ABSENT = "—"

export const clip = (text: string | null | undefined, limit: number): string => {
  const flat = (text ?? "").replace(/\s+/g, " ").replace(SEPARATOR_CHAR, SEPARATOR_REPLACEMENT).trim()
  if (flat === "") return ABSENT
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`
}

export const summarizeAction = (action: ComputerProposal.ActionDraft | null | undefined): string => {
  if (action == null) return ABSENT
  const kind = typeof action.kind === "string" ? action.kind.trim() : ""
  if (kind === "") return ABSENT
  const target = action.target == null ? "" : ` "${action.target}"`
  switch (kind) {
    case "move":
    case "double_click":
      return `${kind}${target}`
    case "click":
      return `${action.button == null || action.button === "left" ? "click" : `${action.button}-click`}${target}`
    case "type":
      return `type "${action.text ?? ""}"`
    case "type_submit":
      return `type_submit "${action.text ?? ""}"`
    case "key":
      return `key ${action.keys ?? ""}`
    case "scroll":
      return `scroll ${action.direction ?? ""}×${action.amount ?? ""}`
    default:
      return `${kind}${target}`
  }
}

export const RENDERED_COLUMNS = ["action", "verdict", "checkpoint"] as const

export const renderLine = (entry: Entry): string =>
  [
    String(entry.n),
    clip(entry.action, FIELD_LIMIT.action),
    clip(entry.verdict, FIELD_LIMIT.verdict),
    clip(entry.checkpoint, FIELD_LIMIT.checkpoint),
  ].join(SEPARATOR)


export type Ledger = ReadonlyArray<Entry>

export const empty: Ledger = []

export const append = (ledger: Ledger, entry: Entry): Ledger => [...ledger, entry]

export const render = (ledger: Ledger): string => ledger.map(renderLine).join("\n")

export const lineLength = (entry: Entry): number => renderLine(entry).length

export const HEADER = "n · did · measured · checkpoint"
