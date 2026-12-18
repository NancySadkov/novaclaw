export * as GenomeViscerals from "./viscerals"

import { Effect } from "effect"
import { Visceral } from "../visceral"
import { VisceralTools } from "../visceral/tools"
import { Touch } from "../visceral/touch"
import * as TemplateVariables from "../template/variables"
import type * as JsonLines from "./json-lines"

export const FLAGS = ["touch", "calc", "diary", "reminders", "messenger", "blockOperator", "sound", "emotion", "react", "feelings"] as const

export type Flag = (typeof FLAGS)[number]

export interface Custom {
  readonly name: string
  readonly params: readonly string[]
  readonly example?: readonly string[]
  readonly about: string
}

export interface Viscerals {
  readonly builtin: Readonly<Partial<Record<Flag, boolean>>> & { readonly act?: readonly string[] }
  readonly custom: readonly Custom[]
  readonly tools: readonly VisceralTools.Line[]
}

export type Read =
  | { readonly ok: true; readonly value: Viscerals | undefined }
  | { readonly ok: false; readonly error: string; readonly at: JsonLines.Path }

const NAME = /^[a-z_]+$/
const PARAM = /^<[^<>]+>$/
const TOOL_PARAM = /^[^~\n]+$/

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const strings = (raw: unknown): readonly string[] | undefined =>
  Array.isArray(raw) && raw.every((item) => typeof item === "string") ? raw.map((item) => item.trim()).filter((item) => item !== "") : undefined

export const read = (raw: unknown): Read => {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  const at: JsonLines.Path = ["viscerals"]
  if (!isObject(raw)) return { ok: false, at, error: "viscerals is an object with builtin, custom and tools" }
  const builtinRaw = raw["builtin"] ?? {}
  if (!isObject(builtinRaw)) return { ok: false, at: [...at, "builtin"], error: "viscerals.builtin is an object of on/off switches" }
  const builtin: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(builtinRaw)) {
    if (key === "act") {
      const verbs = strings(value)
      if (verbs === undefined) return { ok: false, at: [...at, "builtin", "act"], error: "viscerals.builtin.act is a list of verbs" }
      builtin["act"] = verbs
      continue
    }
    if (!(FLAGS as readonly string[]).includes(key))
      return { ok: false, at: [...at, "builtin", key], error: `viscerals.builtin.${key} is unknown; known: ${[...FLAGS, "act"].join(", ")}` }
    if (typeof value !== "boolean") return { ok: false, at: [...at, "builtin", key], error: `viscerals.builtin.${key} is true or false` }
    builtin[key] = value
  }
  const custom: Custom[] = []
  const customRaw = raw["custom"] ?? []
  if (!Array.isArray(customRaw)) return { ok: false, at: [...at, "custom"], error: "viscerals.custom is a list" }
  for (const [index, item] of customRaw.entries()) {
    const here: JsonLines.Path = [...at, "custom", index]
    const name = isObject(item) && typeof item["name"] === "string" ? item["name"].trim() : ""
    if (!NAME.test(name)) return { ok: false, at: here, error: `custom visceral ${index + 1}: a name is lower_snake_case, like press_button` }
    const params = strings(isObject(item) ? (item["params"] ?? []) : [])
    if (params === undefined || params.some((param) => !PARAM.test(param)))
      return { ok: false, at: here, error: `custom visceral ${name}: params is a list like ["<what>"]` }
    const example = isObject(item) && item["example"] !== undefined ? strings(item["example"]) : undefined
    if (isObject(item) && item["example"] !== undefined && example === undefined)
      return { ok: false, at: here, error: `custom visceral ${name}: example is a list of arguments` }
    const about = isObject(item) && typeof item["about"] === "string" ? item["about"].trim() : ""
    if (about === "") return { ok: false, at: here, error: `custom visceral ${name} needs about: what it does, in a few words` }
    custom.push({ name, params, ...(example === undefined ? {} : { example }), about })
  }
  const tools: VisceralTools.Line[] = []
  const toolsRaw = raw["tools"] ?? []
  if (!Array.isArray(toolsRaw)) return { ok: false, at: [...at, "tools"], error: "viscerals.tools is a list" }
  for (const [index, item] of toolsRaw.entries()) {
    const here: JsonLines.Path = [...at, "tools", index]
    const name = isObject(item) && typeof item["name"] === "string" ? item["name"].trim() : ""
    if (!NAME.test(name))
      return { ok: false, at: here, error: `tool visceral ${index + 1}: written as {"name": "shell", "params": ["<command>"], "about": "..."}, the name lower_snake_case` }
    const params = strings(isObject(item) ? (item["params"] ?? []) : [])
    if (params === undefined || params.some((param) => !TOOL_PARAM.test(param)))
      return { ok: false, at: here, error: `tool visceral ${name}: params is a list like ["<query>", "[limit=<integer>]"]` }
    const about = isObject(item) && typeof item["about"] === "string" ? item["about"].trim() : ""
    if (about === "") return { ok: false, at: here, error: `tool visceral ${name} needs about: what it does, as the model reads it` }
    tools.push({ name, params, about })
  }
  return { ok: true, value: { builtin: builtin as Viscerals["builtin"], custom, tools } }
}

const customDefinition = (custom: Custom): Visceral.Definition => ({
  name: custom.name,
  arity: custom.params.length,
  params: custom.params,
  example: custom.example ?? [],
  about: custom.about,
  answers: "acknowledgement",
  run: () => Effect.succeed(Visceral.failed("it only exists in training")),
})

export const enabledOf = (viscerals: Viscerals): Visceral.Enabled => ({
  emotion: viscerals.builtin.emotion === true,
  react: viscerals.builtin.react === true,
  touch: viscerals.builtin.touch === true ? Touch.PALETTE : [],
  calc: viscerals.builtin.calc === true,
  act: viscerals.builtin.act ?? [],
  diary: viscerals.builtin.diary === true,
  reminders: viscerals.builtin.reminders === true,
  messenger: viscerals.builtin.messenger === true,
  blockOperator: viscerals.builtin.blockOperator === true,
  sound: viscerals.builtin.sound === true,
})

export const builtInDefinitions = (viscerals: Viscerals): readonly Visceral.Definition[] => [
  ...Visceral.enabled(enabledOf(viscerals)),
  ...viscerals.custom.map(customDefinition),
]

export const sections = (viscerals: Viscerals, userName: string): { readonly builtIn?: string; readonly tools?: string } => {
  const builtIn = Visceral.promptSection(builtInDefinitions(viscerals), userName, { feelings: viscerals.builtin.feelings === true })
  const tools = VisceralTools.linesSection(viscerals.tools, { commands: viscerals.tools.some((tool) => tool.name === VisceralTools.SHELL) })
  return {
    ...(builtIn === undefined ? {} : { builtIn }),
    ...(tools === undefined ? {} : { tools: TemplateVariables.fill(tools, { OPERATOR_NAME: userName }) }),
  }
}

export const systemPrompt = (systemText: string | undefined, viscerals: Viscerals | undefined, userName: string): string | undefined => {
  if (viscerals === undefined) return systemText
  const rendered = sections(viscerals, userName)
  const joined = [rendered.builtIn, systemText, rendered.tools].filter((part): part is string => part !== undefined && part.trim() !== "")
  return joined.length === 0 ? undefined : joined.join("\n\n")
}
