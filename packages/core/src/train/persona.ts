import { readFileSync } from "node:fs"
import * as Dataset from "./dataset"
import { DatasetTemplate } from "./dataset-template"
import * as JsonLines from "./json-lines"
import { PersonaViscerals } from "./persona-viscerals"
import type * as TrainStore from "./store"
import { Visceral } from "../visceral"

export const FORMAT = "novaclaw.persona/1"

export interface Memory {
  readonly kind: "night" | "folded"
  readonly fromDay: string
  readonly toDay: string
  readonly examples: readonly Dataset.Example[]
  readonly edits?: readonly Dataset.Edit[]
}

export interface Persona {
  readonly format: typeof FORMAT
  readonly name: string
  readonly exported: number
  readonly description?: string
  readonly system_prompt?: string
  readonly identity?: TrainStore.PlanIdentity
  readonly memoryBudget?: number
  readonly tools?: readonly Dataset.ToolDefinition[]
  readonly viscerals?: PersonaViscerals.Viscerals
  readonly conversations: readonly Dataset.Example[]
  readonly memories: readonly Memory[]
}

export type Read =
  | { readonly ok: true; readonly persona: Persona }
  | { readonly ok: false; readonly error: string; readonly at?: JsonLines.Path }

const DAY = /^\d{4}-\d{2}-\d{2}$/

const text = (raw: unknown): string | undefined => (typeof raw === "string" && raw.trim() !== "" ? raw : undefined)

export const belongsToPersonality = (
  run: { readonly id: string; readonly started: number },
  personality: { readonly id: string; readonly created: number } | undefined,
): boolean =>
  personality === undefined || personality.id === `personality_${run.id}` || run.started >= personality.created

export type Found =
  | { readonly ok: true; readonly examples: readonly Dataset.Example[]; readonly name?: string }
  | { readonly ok: false; readonly error: string }

const oneConversationPerLine = (source: string): boolean => {
  const first = source.split("\n").find((line) => line.trim() !== "")
  if (first === undefined) return false
  try {
    const parsed = JSON.parse(first) as { messages?: unknown } | null
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && "messages" in parsed
  } catch {
    return false
  }
}

export const examplesIn = (source: string): Found => {
  if (source.trim() === "") return { ok: false, error: "the file is empty" }
  if (oneConversationPerLine(source)) {
    const read = Dataset.readLines(source)
    if (!read.ok) return { ok: false, error: read.error }
    return read.examples.length === 0 ? { ok: false, error: "the file holds no conversation" } : { ok: true, examples: read.examples }
  }
  const located = JsonLines.located(source)
  if (!located.ok) return { ok: false, error: `line ${located.line}: ${located.error}` }
  const where = (failed: { readonly error: string; readonly at?: JsonLines.Path }): Found => {
    const line = failed.at === undefined ? undefined : located.lineOf(failed.at)
    return { ok: false, error: line === undefined ? failed.error : `line ${line}: ${failed.error}` }
  }
  const parsed: unknown = JSON.parse(source)
  if (Array.isArray(parsed)) {
    const read = Dataset.readExamples(parsed)
    if (!read.ok) return where(read)
    return read.examples.length === 0 ? { ok: false, error: "the list holds no conversation" } : { ok: true, examples: read.examples }
  }
  const read = readFrom(parsed)
  if (!read.ok) return where(read)
  if (read.persona.conversations.length === 0)
    return { ok: false, error: "it is a persona file with no training conversations in it" }
  return { ok: true, examples: read.persona.conversations, name: read.persona.name }
}

export type DatasetFile =
  | { readonly ok: true; readonly examples: readonly Dataset.Example[]; readonly name?: string; readonly source: string; readonly words: Visceral.Words }
  | { readonly ok: false; readonly error: string }

export const readDataset = (file: string): DatasetFile => {
  let source: string
  try {
    source = readFileSync(file, "utf8")
  } catch {
    return { ok: false, error: `${file} cannot be read on this machine` }
  }
  const found = examplesIn(source)
  return found.ok ? { ...found, source, words: Visceral.DEFAULT_WORDS } : { ok: false, error: `${file}: ${found.error}` }
}

export const readExpanded = async (file: string, names: DatasetTemplate.Names): Promise<DatasetFile> => {
  const plain = readDataset(file)
  if (!plain.ok) return plain
  let parsed: unknown
  try {
    parsed = JSON.parse(plain.source)
  } catch {
    return plain
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as { format?: unknown }).format !== FORMAT) return plain
  const expanded = await DatasetTemplate.expand(parsed as Record<string, unknown>, names)
  if (!expanded.ok) return { ok: false, error: `${file}: ${expanded.error}` }
  const read = readFrom(expanded.document)
  if (!read.ok) return { ok: false, error: `${file}: ${read.error}` }
  return {
    ok: true,
    examples: read.persona.conversations,
    name: read.persona.name,
    source: plain.source,
    words: DatasetTemplate.outcomeWordsOf(parsed as Record<string, unknown>),
  }
}

export const read = (raw: unknown): Read => readFrom(raw)

export const RETIRED_SECTIONS = ["personality", "dataset"] as const

export const withCurrentSections = (document: Record<string, unknown>): Record<string, unknown> => {
  if (document["conversations"] !== undefined) return document
  const retired = RETIRED_SECTIONS.find((key) => Array.isArray(document[key]))
  if (retired === undefined) return document
  const { [retired]: conversations, ...rest } = document
  return { ...rest, conversations }
}


const listOf = (raw: unknown): readonly unknown[] => (Array.isArray(raw) ? raw : [])

const readFrom = (raw: unknown): Read => {
  const file = raw as Record<string, unknown> | null
  if (file === null || typeof file !== "object") return { ok: false, error: "not a persona file" }
  if (file.format !== FORMAT) return { ok: false, error: `not a NovaClaw persona file: expected format ${FORMAT}`, at: ["format"] }
  if (file.personalityText !== undefined)
    return { ok: false, error: "personalityText is now description: it is only a note about the persona, never trained or applied", at: ["personalityText"] }
  for (const retired of RETIRED_SECTIONS)
    if (file[retired] !== undefined)
      return { ok: false, error: `${retired} is now conversations: rename the key, the list inside stays as it is`, at: [retired] }
  if (file.system_prompt !== undefined && typeof file.system_prompt !== "string")
    return { ok: false, error: "system_prompt is the text every conversation is trained with, unless that conversation says system_prompt: false", at: ["system_prompt"] }
  const viscerals = PersonaViscerals.read(file.viscerals)
  if (!viscerals.ok) return viscerals
  const systemPrompt = PersonaViscerals.systemPrompt(text(file.system_prompt), viscerals.value, text(file.user_name) ?? "the user")
  const tools = Dataset.toolsOf(file.tools)
  if (!tools.ok) return tools
  const section = (label: string, items: unknown, prefix: JsonLines.Path) => {
    const read = Dataset.readExamples(listOf(items), tools.value, systemPrompt)
    return read.ok ? read : { ok: false as const, at: [...prefix, ...read.at], error: label === "" ? read.error : `${label} ${read.error}` }
  }
  const conversations = section("", file.conversations, ["conversations"])
  if (!conversations.ok) return conversations
  const memories: Memory[] = []
  for (const [index, item] of listOf(file.memories).entries()) {
    const memory = item as Record<string, unknown> | null
    if (memory === null || typeof memory !== "object") return { ok: false, error: `memory ${index + 1} is not an object`, at: ["memories", index] }
    const fromDay = text(memory.fromDay)
    const toDay = text(memory.toDay)
    if (fromDay === undefined || toDay === undefined || !DAY.test(fromDay) || !DAY.test(toDay))
      return { ok: false, error: `memory ${index + 1} needs fromDay and toDay as YYYY-MM-DD`, at: ["memories", index] }
    const examples = section(`memory ${fromDay}..${toDay}`, memory.examples, ["memories", index, "examples"])
    if (!examples.ok) return examples
    if (examples.examples.length === 0) continue
    const edits = listOf(memory.edits).filter(
      (edit): edit is Dataset.Edit =>
        typeof (edit as Dataset.Edit | null)?.key === "string" &&
        (typeof (edit as Dataset.Edit).text === "string" || (edit as Dataset.Edit).drop === true),
    )
    memories.push({
      kind: memory.kind === "folded" ? "folded" : "night",
      fromDay,
      toDay,
      examples: examples.examples,
      ...(edits.length === 0 ? {} : { edits }),
    })
  }
  if (conversations.examples.length === 0 && memories.length === 0) return { ok: false, error: "the file holds no training examples" }
  const identity = (file.identity ?? undefined) as Record<string, unknown> | undefined
  const picked: Record<string, string> = {}
  for (const key of ["relation", "addressOperatorAs", "born", "goal", "reasoningStyle", "answerStyle"] as const) {
    const value = text(identity?.[key])
    if (value !== undefined) picked[key] = value
  }
  const budget = typeof file.memoryBudget === "number" && Number.isInteger(file.memoryBudget) && file.memoryBudget >= 50 ? file.memoryBudget : undefined
  return {
    ok: true,
    persona: {
      format: FORMAT,
      name: text(file.name) ?? "persona",
      exported: typeof file.exported === "number" ? file.exported : 0,
      ...(text(file.description) === undefined ? {} : { description: text(file.description)! }),
      ...(systemPrompt === undefined ? {} : { system_prompt: systemPrompt }),
      ...(Object.keys(picked).length === 0 ? {} : { identity: picked as TrainStore.PlanIdentity }),
      ...(budget === undefined ? {} : { memoryBudget: budget }),
      ...(tools.value === undefined ? {} : { tools: tools.value }),
      ...(viscerals.value === undefined ? {} : { viscerals: viscerals.value }),
      conversations: conversations.examples,
      memories,
    },
  }
}
