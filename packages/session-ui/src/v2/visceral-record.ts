import { Touch } from "@novaclaw/core/visceral/touch"
import { visceralNamesIn } from "@novaclaw/core/session/notice"

export interface VisceralRecord {
  readonly name: string
  readonly detail: string
  readonly outcome: string
}

const CALL = /^~([a-z_]+)(?:[ (]([^~]*?))?\)?~\s*([\s\S]*)$/

const humanized = (id: string): string => {
  const words = id.trim().replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const touchDetail = (args: string): string => {
  const [first = "", ...rest] = args.trim().split(/\s+/)
  const manner = Touch.mannerOf(first)
  const id = manner === undefined ? args.trim() : rest.join(" ")
  const kind = Touch.named(id)
  const label = kind?.label ?? humanized(id)
  const shown = kind === undefined ? label : `${kind.emoji} ${label}`
  return manner === undefined ? shown : `${shown} · ${manner}`
}

export const visceralRecord = (text: string): VisceralRecord | undefined => {
  const trimmed = text.trim()
  const matched = CALL.exec(trimmed)
  if (matched === null) {
    const name = visceralNamesIn(trimmed)[0]
    return name === undefined ? undefined : { name, detail: "", outcome: trimmed }
  }
  const name = matched[1]!
  const args = (matched[2] ?? "").trim()
  const outcome = (matched[3] ?? "").trim()
  return { name, detail: name === "touch" ? touchDetail(args) : args, outcome }
}
