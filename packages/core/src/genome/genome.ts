import { createHash } from "node:crypto"
import * as Conversation from "./conversation"
import * as JsonLines from "./json-lines"
import * as Segment from "./segment"
import { GenomeTemplate } from "./template"
import { GenomeViscerals } from "./viscerals"
import { Visceral } from "../visceral"

export const FORMAT = "novaclaw.genome/2"
export const GENE_FORMAT = "novaclaw.gene/2"
export const OVERRIDES = ["variables", "system_prompt", "viscerals", "tools"] as const

export const KINDS = ["identity", "skill", "opinions", "memories", "other"] as const
export type Kind = (typeof KINDS)[number]

export const SPLICE_ROLES = ["host", "guest", "none"] as const
export type SpliceRole = (typeof SPLICE_ROLES)[number]

export const PROVENANCES = Segment.PROVENANCES
export type Provenance = Segment.Provenance

export const WEIGHT_RANGE = [0.1, 10] as const
export const SPLICE_RANGE = [0, 1] as const
export const SECTION_ID = /^[a-z][a-z0-9-]{0,39}$/

export interface Parent {
  readonly name: string
  readonly generation: number
  readonly fingerprint: string
}

export interface Lineage {
  readonly generation: number
  readonly parents: readonly Parent[]
}

export interface Link {
  readonly seed: number
  readonly splice: number
}

export const DEFAULT_LINK: Link = { seed: 1, splice: 0 }

export interface Train {
  readonly epochs: number
  readonly no_think: number
  readonly erase_identity: boolean
  readonly test_after: boolean
  readonly unlearn: readonly string[]
}

export const EPOCHS_RANGE = [1, 50] as const
export const DEFAULT_TRAIN: Train = { epochs: 2, no_think: Conversation.NO_THINK_SHARE, erase_identity: false, test_after: false, unlearn: [] }
export const DEFAULT_LINEAGE: Lineage = { generation: 0, parents: [] }
export const NO_THINK_RANGE = [0, Conversation.NO_THINK_SHARE_MAX] as const
export const UNLEARN_PHRASES_MAX = 20
export const UNLEARN_PHRASE_CHARS = 120

export const unlearnPhrasesOf = (raw: unknown): readonly string[] => {
  if (!Array.isArray(raw)) return []
  const phrases = raw.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, UNLEARN_PHRASE_CHARS))
  return [...new Set(phrases.filter((phrase) => phrase !== ""))].slice(0, UNLEARN_PHRASES_MAX)
}

export interface Section {
  readonly id: string
  readonly title: string
  readonly about?: string
  readonly kind: Kind
  readonly on: boolean
  readonly weight: number
  readonly germline: boolean
  readonly splice: SpliceRole
  readonly variables?: readonly unknown[]
  readonly system_prompt?: string
  readonly viscerals?: unknown
  readonly tools?: readonly unknown[]
  readonly segments: readonly Segment.Segment[]
}

export interface Document {
  readonly format: typeof FORMAT
  readonly name: string
  readonly description?: string
  readonly lineage: Lineage
  readonly link: Link
  readonly train: Train
  readonly variables?: readonly unknown[]
  readonly system_prompt?: string
  readonly viscerals?: unknown
  readonly tools?: readonly unknown[]
  readonly sections: readonly Section[]
}

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string; readonly at?: JsonLines.Path }

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const text = (raw: unknown): string | undefined => (typeof raw === "string" && raw.trim() !== "" ? raw : undefined)

const fail = (error: string, at?: JsonLines.Path) => ({ ok: false as const, error, ...(at === undefined ? {} : { at }) })

const strayOf = (raw: Record<string, unknown>, known: readonly string[], what: string, at: JsonLines.Path): Checked<never> | undefined => {
  const stray = Object.keys(raw).find((key) => !known.includes(key))
  return stray === undefined ? undefined : fail(`${what}${stray} is not a setting here; they are ${known.join(", ")}`, [...at, stray])
}

const missingOf = (raw: Record<string, unknown>, required: readonly string[], what: string, at: JsonLines.Path, whole: string): Checked<never> | undefined => {
  const missing = required.find((key) => raw[key] === undefined)
  return missing === undefined ? undefined : fail(`${what}${missing} is missing: ${whole} needs every one of ${required.join(", ")}, with no defaults`, at)
}

const LINEAGE_KEYS = ["generation", "parents"] as const

const lineageOf = (raw: unknown): Checked<Lineage> => {
  if (!isObject(raw)) return fail(`lineage is missing or not an object; it holds ${LINEAGE_KEYS.join(" and ")}, like {"generation": 0, "parents": []} for a genome nobody bred`, ["lineage"])
  const off = strayOf(raw, LINEAGE_KEYS, "lineage.", ["lineage"]) ?? missingOf(raw, LINEAGE_KEYS, "lineage.", ["lineage"], "lineage")
  if (off !== undefined) return off
  const generation = raw.generation
  if (typeof generation !== "number" || !Number.isInteger(generation) || generation < 0)
    return fail("lineage.generation is a whole number, 0 for a genome nobody bred", ["lineage", "generation"])
  const parents: Parent[] = []
  if (!Array.isArray(raw.parents)) return fail("lineage.parents is a list of the two parents, empty for a genome nobody bred", ["lineage", "parents"])
  for (const [index, parent] of raw.parents.entries()) {
    if (!isObject(parent) || text(parent.name) === undefined)
      return fail(`parent ${index + 1} needs a name`, ["lineage", "parents", index])
    parents.push({
      name: text(parent.name)!,
      generation: typeof parent.generation === "number" ? parent.generation : 0,
      fingerprint: typeof parent.fingerprint === "string" ? parent.fingerprint : "",
    })
  }
  return { ok: true, value: { generation, parents } }
}

const LINK_KEYS = ["seed", "splice"] as const

const linkOf = (raw: unknown): Checked<Link> => {
  if (!isObject(raw)) return fail(`link is missing or not an object; it holds ${LINK_KEYS.join(" and ")}, like {"seed": 1, "splice": 0}`, ["link"])
  const off = strayOf(raw, LINK_KEYS, "link.", ["link"]) ?? missingOf(raw, LINK_KEYS, "link.", ["link"], "link")
  if (off !== undefined) return off
  const seed = raw.seed
  if (typeof seed !== "number" || !Number.isInteger(seed)) return fail("link.seed is a whole number: the same seed links the same epoch", ["link", "seed"])
  const splice = raw.splice
  if (typeof splice !== "number" || splice < SPLICE_RANGE[0] || splice > SPLICE_RANGE[1])
    return fail("link.splice is the share of task conversations that get an interruption spliced in, from 0 to 1", ["link", "splice"])
  return { ok: true, value: { seed, splice } }
}

const TRAIN_KEYS = ["epochs", "no_think", "erase_identity", "test_after", "unlearn"] as const

const trainOf = (raw: unknown): Checked<Train> => {
  if (!isObject(raw))
    return fail(`train is missing or not an object; it holds ${TRAIN_KEYS.join(", ")}, like ${JSON.stringify(DEFAULT_TRAIN)}`, ["train"])
  const off = strayOf(raw, TRAIN_KEYS, "train.", ["train"]) ?? missingOf(raw, TRAIN_KEYS, "train.", ["train"], "train")
  if (off !== undefined) return off
  const { epochs, no_think, erase_identity, test_after, unlearn } = raw
  if (typeof epochs !== "number" || !Number.isInteger(epochs) || epochs < EPOCHS_RANGE[0] || epochs > EPOCHS_RANGE[1])
    return fail(`train.epochs is how many times the epoch is trained, a whole number from ${EPOCHS_RANGE[0]} to ${EPOCHS_RANGE[1]}`, ["train", "epochs"])
  if (typeof no_think !== "number" || !Number.isInteger(no_think) || no_think < NO_THINK_RANGE[0] || no_think > NO_THINK_RANGE[1])
    return fail(`train.no_think is the whole percent of the epoch that answers with thinking off, from ${NO_THINK_RANGE[0]} to ${NO_THINK_RANGE[1]}`, ["train", "no_think"])
  if (typeof erase_identity !== "boolean") return fail("train.erase_identity is true or false", ["train", "erase_identity"])
  if (typeof test_after !== "boolean") return fail("train.test_after is true or false", ["train", "test_after"])
  if (!Array.isArray(unlearn) || unlearn.some((phrase) => typeof phrase !== "string"))
    return fail("train.unlearn is a list of phrases I should stop writing, empty for none", ["train", "unlearn"])
  return { ok: true, value: { epochs, no_think, erase_identity, test_after, unlearn: unlearnPhrasesOf(unlearn) } }
}

const SECTION_REQUIRED = ["title", "kind", "on", "weight", "germline", "splice", "segments"] as const
const SECTION_KEYS = ["id", ...SECTION_REQUIRED, "about", ...OVERRIDES] as const

const sectionOf = (raw: unknown, index: number, seen: Set<string>): Checked<Section> => {
  const at: JsonLines.Path = ["sections", index]
  if (!isObject(raw)) return fail(`section ${index + 1} is not an object`, at)
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (!SECTION_ID.test(id))
    return fail(`section ${index + 1} needs an id of lowercase letters, digits and dashes, like identity or tool-calls`, [...at, "id"])
  if (seen.has(id)) return fail(`two sections are both called ${id}; each section id is used once`, [...at, "id"])
  seen.add(id)
  const off = strayOf(raw, SECTION_KEYS, `section ${id}: `, at) ?? missingOf(raw, SECTION_REQUIRED, `section ${id}: `, at, "a gene")
  if (off !== undefined) return off
  const kind = raw.kind
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
    return fail(`section ${id}: kind is one of ${KINDS.join(", ")}`, [...at, "kind"])
  const on = raw.on
  if (typeof on !== "boolean") return fail(`section ${id}: on is true or false`, [...at, "on"])
  const weight = raw.weight
  if (typeof weight !== "number" || weight < WEIGHT_RANGE[0] || weight > WEIGHT_RANGE[1])
    return fail(`section ${id}: weight is how many times each conversation is trained per epoch, from ${WEIGHT_RANGE[0]} to ${WEIGHT_RANGE[1]}`, [...at, "weight"])
  const germline = raw.germline
  if (typeof germline !== "boolean") return fail(`section ${id}: germline is true or false`, [...at, "germline"])
  const splice = raw.splice
  if (typeof splice !== "string" || !(SPLICE_ROLES as readonly string[]).includes(splice))
    return fail(`section ${id}: splice is host, guest or none`, [...at, "splice"])
  if (raw.system_prompt !== undefined && typeof raw.system_prompt !== "string")
    return fail(`section ${id}: system_prompt is the text this gene trains with in place of the genome's`, [...at, "system_prompt"])
  const ownVariables = GenomeTemplate.variablesOf(raw.variables)
  if (!ownVariables.ok) return fail(`section ${id}: ${ownVariables.error}`, [...at, "variables"])
  const outcome = ownVariables.variables.find((variable) => Object.hasOwn(GenomeTemplate.OUTCOME_VARIABLES, variable.name))
  if (outcome !== undefined)
    return fail(`section ${id}: ${outcome.name} is one word list for the whole genome; set it in the genome's variables, not a gene's`, [...at, "variables"])
  if (raw.tools !== undefined && !Array.isArray(raw.tools)) return fail(`section ${id}: tools is a list of tool definitions`, [...at, "tools"])
  if (raw.viscerals !== undefined && !isObject(raw.viscerals))
    return fail(`section ${id}: viscerals is an object like the genome's, with builtin, custom and tools`, [...at, "viscerals"])
  if (!Array.isArray(raw.segments)) return fail(`section ${id} has no segments list; ${Segment.GRAMMAR}`, [...at, "segments"])
  const segments: Segment.Segment[] = []
  for (const [position, segment] of raw.segments.entries()) {
    const problem = Segment.problemOf(segment)
    if (problem !== undefined)
      return fail(`section ${id}: segment ${position + 1} ${problem.error}`, [...at, "segments", position, ...(problem.at === undefined ? [] : [problem.at])])
    segments.push(segment as string[])
  }
  return {
    ok: true,
    value: {
      id,
      title: raw.title as string,
      ...(text(raw.about) === undefined ? {} : { about: text(raw.about)! }),
      kind: kind as Kind,
      on,
      weight,
      germline,
      splice: splice as SpliceRole,
      ...(raw.variables === undefined ? {} : { variables: raw.variables as unknown[] }),
      ...(raw.system_prompt === undefined ? {} : { system_prompt: raw.system_prompt as string }),
      ...(raw.viscerals === undefined ? {} : { viscerals: raw.viscerals }),
      ...(raw.tools === undefined ? {} : { tools: raw.tools as unknown[] }),
      segments,
    },
  }
}

export const overrides = (section: Section): boolean => OVERRIDES.some((key) => section[key] !== undefined)

const mergedVariables = (header: readonly unknown[] | undefined, own: readonly unknown[]): readonly unknown[] => {
  const nameOf = (variable: unknown) => (isObject(variable) ? variable.name : undefined)
  const replaced = new Map(own.map((variable) => [nameOf(variable), variable]))
  const kept = (header ?? []).map((variable) => replaced.get(nameOf(variable)) ?? variable)
  const known = new Set((header ?? []).map(nameOf))
  return [...kept, ...own.filter((variable) => !known.has(nameOf(variable)))]
}

const mergedViscerals = (header: unknown, own: unknown): unknown => {
  if (!isObject(own)) return header
  if (!isObject(header)) return own
  const builtin = isObject(header.builtin) || isObject(own.builtin) ? { ...(isObject(header.builtin) ? header.builtin : {}), ...(isObject(own.builtin) ? own.builtin : {}) } : undefined
  return { ...header, ...own, ...(builtin === undefined ? {} : { builtin }) }
}

export const geneDocument = (document: Document, section: Section): Document => {
  const { variables, system_prompt, viscerals, tools, ...gene } = section
  const merged = variables === undefined ? document.variables : mergedVariables(document.variables, variables)
  const visceralsMerged = viscerals === undefined ? document.viscerals : mergedViscerals(document.viscerals, viscerals)
  return {
    ...document,
    ...(merged === undefined ? {} : { variables: merged }),
    ...(system_prompt === undefined ? {} : { system_prompt }),
    ...(visceralsMerged === undefined ? {} : { viscerals: visceralsMerged }),
    ...(tools === undefined ? {} : { tools }),
    sections: [gene],
  }
}

const HEADER_REQUIRED = ["format", "name", "lineage", "link", "train", "sections"] as const
const HEADER_KEYS = [...HEADER_REQUIRED, "description", ...OVERRIDES] as const

export const documentOf = (raw: unknown): Checked<Document> => {
  if (!isObject(raw)) return fail("a genome is a JSON object")
  if (raw.format !== FORMAT) return fail(`not a NovaClaw genome: expected format ${FORMAT}`, ["format"])
  const off = strayOf(raw, HEADER_KEYS, "", []) ?? missingOf(raw, HEADER_REQUIRED, "", [], "a genome")
  if (off !== undefined) return off
  if (text(raw.name) === undefined) return fail("name is the genome's name, a non-empty text", ["name"])
  if (raw.system_prompt !== undefined && typeof raw.system_prompt !== "string")
    return fail("system_prompt is the text a segment trains with when it holds the system_prompt flag", ["system_prompt"])
  const variables = GenomeTemplate.variablesOf(raw.variables)
  if (!variables.ok) return fail(variables.error, ["variables"])
  const lineage = lineageOf(raw.lineage)
  if (!lineage.ok) return lineage
  const link = linkOf(raw.link)
  if (!link.ok) return link
  const train = trainOf(raw.train)
  if (!train.ok) return train
  if (!Array.isArray(raw.sections)) return fail("a genome needs a sections list", ["sections"])
  const seen = new Set<string>()
  const sections: Section[] = []
  for (const [index, item] of raw.sections.entries()) {
    const section = sectionOf(item, index, seen)
    if (!section.ok) return section
    sections.push(section.value)
  }
  return {
    ok: true,
    value: {
      format: FORMAT,
      name: text(raw.name)!,
      ...(text(raw.description) === undefined ? {} : { description: text(raw.description)! }),
      lineage: lineage.value,
      link: link.value,
      train: train.value,
      ...(raw.variables === undefined ? {} : { variables: raw.variables as unknown[] }),
      ...(raw.system_prompt === undefined ? {} : { system_prompt: raw.system_prompt as string }),
      ...(raw.viscerals === undefined ? {} : { viscerals: raw.viscerals }),
      ...(raw.tools === undefined ? {} : { tools: raw.tools as unknown[] }),
      sections,
    },
  }
}

export const blank = (agentName: string, userName: string): Document => ({
  format: FORMAT,
  name: agentName,
  description: "",
  lineage: DEFAULT_LINEAGE,
  link: DEFAULT_LINK,
  train: DEFAULT_TRAIN,
  variables: GenomeTemplate.nameVariables(agentName, userName),
  system_prompt: "",
  tools: [],
  sections: [
    { id: "identity", title: "Identity", kind: "identity", on: true, weight: 1, germline: true, splice: "guest", segments: [] },
    { id: "skills", title: "Skills", kind: "skill", on: true, weight: 1, germline: false, splice: "host", segments: [] },
  ],
})

export const example = (agentName: string, userName: string): Document => {
  const fresh = blank(agentName, userName)
  return {
    ...fresh,
    tools: [
      {
        type: "function",
        function: {
          name: "websearch",
          description: "Search the web for current information.",
          parameters: { type: "object", properties: { query: { type: "string", description: "What to search the web for" } }, required: ["query"] },
        },
      },
    ],
    link: { seed: 1, splice: 0.2 },
    sections: fresh.sections.map((section) =>
      section.id === "identity"
        ? {
            ...section,
            segments: [
              ["system_prompt", "mate:Who are you?", "you:I'm #<YOU>."],
              ["system_prompt", "mate:Do you remember my name?", "you:You're #<MATE>."],
            ],
          }
        : {
            ...section,
            segments: [
              [
                "system_prompt",
                "mate:What is in the news today?",
                "reason:I should look it up rather than guess.",
                'call:websearch {"query":"top news today"}',
                "tool:1. Example headline - Example News",
                "you:The top story today is the example headline.",
                "mate:Anything about the weather?",
                "you:Nothing in the headlines; I can look it up if you want.",
              ],
            ],
          },
    ),
  }
}

const templatedStrings = (value: unknown): boolean =>
  typeof value === "string"
    ? GenomeTemplate.usesTemplate(value)
    : Array.isArray(value)
      ? value.some(templatedStrings)
      : isObject(value) && Object.values(value).some(templatedStrings)

const segmentFrom = (example: Conversation.Example, sharedSystem?: string): Segment.Segment =>
  Segment.segmentOf(example.messages, {
    ...(example.system !== undefined && example.system === sharedSystem ? { sharedSystem: true } : example.system === undefined ? {} : { system: example.system }),
    ...(example.tools === undefined ? {} : { tools: example.tools }),
    ...(templatedStrings(example) ? { literal: true } : {}),
  })

const oneConversationPerLine = (source: string): boolean => {
  const first = source.split("\n").find((line) => line.trim() !== "")
  if (first === undefined) return false
  try {
    const parsed = JSON.parse(first) as unknown
    return isObject(parsed) && "messages" in parsed
  } catch {
    return false
  }
}

const fromConversations = (examples: readonly Conversation.Example[], name: string): Checked<Document> =>
  documentOf({
    format: FORMAT,
    name,
    lineage: DEFAULT_LINEAGE,
    link: DEFAULT_LINK,
    train: DEFAULT_TRAIN,
    sections: [
      { id: "conversations", title: "Conversations", kind: "other", on: true, weight: 1, germline: true, splice: "none", segments: examples.map((example) => segmentFrom(example)) },
    ],
  })

export type Opened =
  | { readonly ok: true; readonly document: Document; readonly convertedFrom?: "conversations" }
  | { readonly ok: false; readonly error: string }

export const parse = (source: string, name = "genome"): Opened => {
  if (source.trim() === "") return { ok: false, error: "the file is empty" }
  if (oneConversationPerLine(source)) {
    const read = Conversation.readLines(source)
    if (!read.ok) return { ok: false, error: read.error }
    const converted = fromConversations(read.examples, name)
    return converted.ok ? { ok: true, document: converted.value, convertedFrom: "conversations" } : { ok: false, error: converted.error }
  }
  const located = JsonLines.located(source)
  if (!located.ok) return { ok: false, error: `line ${located.line}: ${located.error}` }
  const where = (failed: { readonly error: string; readonly at?: JsonLines.Path }): Opened => {
    const line = failed.at === undefined ? undefined : located.lineOf(failed.at)
    return { ok: false, error: line === undefined ? failed.error : `line ${line}: ${failed.error}` }
  }
  const parsed: unknown = JSON.parse(source)
  if (Array.isArray(parsed)) {
    const read = Conversation.readExamples(parsed)
    if (!read.ok) return where(read)
    const converted = fromConversations(read.examples, name)
    return converted.ok ? { ok: true, document: converted.value, convertedFrom: "conversations" } : where(converted)
  }
  const read = documentOf(parsed)
  return read.ok ? { ok: true, document: read.value } : where(read)
}

export const fingerprintOfDocument = (document: Document): string =>
  createHash("sha256").update(JSON.stringify(document)).digest("hex")

export interface ReadSection {
  readonly section: Section
  readonly examples: readonly { readonly example: Conversation.Example; readonly by: Provenance }[]
}

export const sectionsRead = (
  expanded: Record<string, unknown>,
  userName: string | undefined,
): Checked<{ readonly sections: readonly ReadSection[]; readonly systemPrompt?: string }> => {
  const document = documentOf(expanded)
  if (!document.ok) return document
  const viscerals = GenomeViscerals.read(expanded.viscerals)
  if (!viscerals.ok) return viscerals
  const systemPrompt = GenomeViscerals.systemPrompt(text(expanded.system_prompt), viscerals.value, userName ?? "the user")
  const tools = Conversation.toolsOf(expanded.tools)
  if (!tools.ok) return tools
  const sections: ReadSection[] = []
  for (const [index, section] of document.value.sections.entries()) {
    const read = Segment.examplesOf(section.segments, tools.value, systemPrompt)
    if (!read.ok) return fail(`section ${section.id}: ${read.error}`, ["sections", index, "segments", ...read.at])
    sections.push({
      section,
      examples: read.examples.map((example, position) => ({ example, by: Segment.provenanceOf(section.segments[position] ?? []) })),
    })
  }
  return { ok: true, value: { sections, ...(systemPrompt === undefined ? {} : { systemPrompt }) } }
}

export const outcomeWordsOf = (document: Document): Visceral.Words =>
  GenomeTemplate.outcomeWordsOf(document as unknown as Record<string, unknown>)

export const withSection = (document: Document, section: Section): Document => {
  const at = document.sections.findIndex((existing) => existing.id === section.id)
  const sections = at === -1 ? [...document.sections, section] : document.sections.map((existing, index) => (index === at ? section : existing))
  return { ...document, sections }
}
