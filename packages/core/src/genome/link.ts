import { createHash } from "node:crypto"
import { GeneMap } from "./gene-map"
import * as Conversation from "./conversation"
import * as Genome from "./genome"
import * as GenomeFiles from "./files"
import * as GenomeRandom from "./random"
import * as JsonLines from "./json-lines"
import { GenomeTemplate } from "./template"
import type { Visceral } from "../visceral"

export interface Options {
  readonly now?: number
  readonly seed?: number
  readonly splice?: number
  readonly noThink?: number
  readonly where?: JsonLines.Where
}

export interface SectionCount {
  readonly id: string
  readonly title: string
  readonly kind: Genome.Kind
  readonly on: boolean
  readonly conversations: number
  readonly linked: number
}

export interface Warning {
  readonly level: "info" | "weak" | "strong"
  readonly text: string
  readonly places?: readonly string[]
}

export interface Linked {
  readonly name: string
  readonly train: Genome.Train
  readonly noThink: number
  readonly description?: string
  readonly examples: readonly Conversation.Example[]
  readonly origins: readonly GeneMap.Origin[]
  readonly words: Visceral.Words
  readonly sections: readonly SectionCount[]
  readonly spliced: number
  readonly duplicates: number
  readonly withoutThinking: number
  readonly byModel: number
  readonly germline: number
  readonly warnings: readonly Warning[]
}

export type Result = ({ readonly ok: true } & Linked) | { readonly ok: false; readonly error: string }

export const MODEL_SHARE_WARN = 0.5
export const GERMLINE_SHARE_WARN = 0.1

const keyOf = (example: Conversation.Example): string => JSON.stringify(example)

const weighed = <T>(items: readonly T[], weight: number, random: GenomeRandom.Random): T[] => {
  if (items.length === 0) return []
  const whole = Math.floor(weight)
  const extra = Math.round((weight - whole) * items.length)
  const copies = Array.from({ length: whole }, () => items).flat()
  const picked = [...copies, ...GenomeRandom.sample(items, extra, random)]
  return picked.length === 0 ? GenomeRandom.sample(items, 1, random) : picked
}

export const breaksIn = (example: Conversation.Example): readonly number[] => {
  const interior = example.messages.flatMap((message, index) =>
    index > 0 && message.role === "user" && Conversation.settledAt(example.messages, index - 1) ? [index] : [],
  )
  if (interior.length > 0) return interior
  return example.messages.length > 1 && Conversation.settledAt(example.messages, example.messages.length - 1) ? [example.messages.length] : []
}

export const exchangeOf = (example: Conversation.Example): readonly Conversation.Message[] | undefined => {
  const [first, second] = example.messages
  if (first?.role !== "user" || second === undefined || !Conversation.settledAt(example.messages, 1) || second.learn === false) return undefined
  return [first, second]
}

export const spliced = (
  host: Conversation.Example,
  guest: readonly Conversation.Message[],
  random: GenomeRandom.Random,
): Conversation.Example | undefined => {
  const breaks = breaksIn(host)
  if (breaks.length === 0) return undefined
  const at = breaks[Math.floor(random() * breaks.length)]!
  return { ...host, messages: [...host.messages.slice(0, at), ...guest, ...host.messages.slice(at)] }
}

const shareOf = (part: number, whole: number) => (whole === 0 ? 0 : part / whole)

const locatedError = (failed: { readonly error: string; readonly at?: JsonLines.Path }, where: JsonLines.Where | undefined): string => {
  const spot = failed.at === undefined ? undefined : where?.(failed.at)
  return spot === undefined ? failed.error : `${JsonLines.spotText(spot)}: ${failed.error}`
}

const geneWhere = (where: JsonLines.Where | undefined, index: number): JsonLines.Where | undefined =>
  where === undefined ? undefined : (path) => where(path[0] === "sections" && path[1] === 0 ? ["sections", index, ...path.slice(2)] : path)

const readPart = async (
  document: Genome.Document,
  where: JsonLines.Where | undefined,
  now: number,
): Promise<Genome.Checked<{ readonly sections: readonly Genome.ReadSection[]; readonly description?: string }>> => {
  const structure = Genome.sectionsRead(document as unknown as Record<string, unknown>, undefined)
  if (!structure.ok) return { ok: false, error: locatedError(structure, where) }
  const expanded = await GenomeTemplate.expand(document as unknown as Record<string, unknown>, where, now)
  if (!expanded.ok) return { ok: false, error: expanded.error }
  const userName = expanded.literals[GenomeTemplate.MATE]
  const read = Genome.sectionsRead(expanded.document as Record<string, unknown>, userName)
  if (!read.ok) return { ok: false, error: read.error }
  const description = (expanded.document as Record<string, unknown>)["description"]
  return { ok: true, value: { sections: read.value.sections, ...(typeof description === "string" && description.trim() !== "" ? { description } : {}) } }
}

export const readGenes = async (
  document: Genome.Document,
  where: JsonLines.Where | undefined,
  now: number,
): Promise<Genome.Checked<{ readonly sections: readonly Genome.ReadSection[]; readonly description?: string }>> => {
  const shared = { ...document, sections: document.sections.map((section) => (Genome.overrides(section) ? { ...section, segments: [] } : section)) }
  const read = await readPart(shared, where, now)
  if (!read.ok) return read
  const sections = [...read.value.sections]
  for (const [index, section] of document.sections.entries()) {
    if (!Genome.overrides(section)) continue
    const own = await readPart(Genome.geneDocument(document, section), geneWhere(where, index), now)
    if (!own.ok) return { ok: false, error: `section ${section.id}, with its own ${Genome.OVERRIDES.filter((key) => section[key] !== undefined).join(", ")}: ${own.error}` }
    sections[index] = own.value.sections[0]!
  }
  return { ok: true, value: { ...read.value, sections } }
}

export const link = async (document: Genome.Document, options: Options = {}): Promise<Result> => {
  const now = options.now ?? Date.now()
  const seed = options.seed ?? document.link.seed
  const spliceShare = Math.min(Math.max(options.splice ?? document.link.splice, Genome.SPLICE_RANGE[0]), Genome.SPLICE_RANGE[1])
  const read = await readGenes(document, options.where, now)
  if (!read.ok) return { ok: false, error: read.error }
  const random = GenomeRandom.seeded(`link:${seed}`)
  const seen = new Set<string>()
  let duplicates = 0
  const counts: SectionCount[] = []
  const linked: {
    readonly example: Conversation.Example
    readonly by: Genome.Provenance
    readonly place: GeneMap.Place
    readonly section: Genome.Section
  }[] = []
  for (const { section, examples } of read.value.sections) {
    if (!section.on) {
      counts.push({ id: section.id, title: section.title, kind: section.kind, on: false, conversations: examples.length, linked: 0 })
      continue
    }
    const placed = examples.map((item, position) => ({ ...item, place: { gene: section.id, conversation: position + 1 } }))
    const unique = placed.filter(({ example }) => {
      const key = keyOf(example)
      if (seen.has(key)) {
        duplicates += 1
        return false
      }
      seen.add(key)
      return true
    })
    const chosen = weighed(unique, section.weight, random)
    counts.push({ id: section.id, title: section.title, kind: section.kind, on: true, conversations: examples.length, linked: chosen.length })
    for (const item of chosen) linked.push({ ...item, section })
  }
  const origins = new Map<Conversation.Example, GeneMap.Origin>()
  for (const { example, section, place } of linked) origins.set(example, { genes: [section.id], at: [place] })
  const guestGenes: string[] = []
  const guestPlaces: GeneMap.Place[] = []
  const guests = linked
    .filter(({ section }) => section.splice === "guest")
    .flatMap(({ example, section, place }) => {
      const exchange = exchangeOf(example)
      if (exchange === undefined) return []
      guestGenes.push(section.id)
      guestPlaces.push(place)
      return [...exchange]
    })
  const pairs: (readonly Conversation.Message[])[] = []
  for (let index = 0; index + 1 < guests.length; index += 2) pairs.push([guests[index]!, guests[index + 1]!])
  const hosts = linked.filter(({ section, example }) => section.splice === "host" && breaksIn(example).length > 0)
  const spliceCount = pairs.length === 0 ? 0 : Math.round(spliceShare * hosts.length)
  const splicedExamples = GenomeRandom.sample(hosts, spliceCount, random).flatMap(({ example, section, place }) => {
    const picked = Math.floor(random() * pairs.length)
    const made = spliced(example, pairs[picked]!, random)
    if (made === undefined) return []
    origins.set(made, { genes: [...new Set([section.id, guestGenes[picked]!])], at: [place, guestPlaces[picked]!] })
    return [made]
  })
  const plain = [...linked.map(({ example }) => example), ...splicedExamples]
  const noThink = options.noThink ?? document.train.no_think
  const mixed = Conversation.mixedWithoutThinking(plain, noThink)
  const thinking = plain.filter(Conversation.thinks)
  for (let copy = 0; copy < mixed.added; copy++) {
    const source = thinking[Math.floor((copy * thinking.length) / mixed.added)]!
    const from = origins.get(source)!
    origins.set(mixed.examples[plain.length + copy]!, { genes: from.genes, at: from.at, noThink: true })
  }
  const examples = GenomeRandom.shuffled(mixed.examples, random)
  const byModel = linked.filter(({ by }) => by === "model").length
  const germline = linked.filter(({ section }) => section.germline).length
  const warnings: Warning[] = []
  if (linked.length === 0) warnings.push({ level: "strong", text: "No conversation is linked: every section is off or empty." })
  if (shareOf(byModel, linked.length) > MODEL_SHARE_WARN)
    warnings.push({
      level: "strong",
      text: `${byModel} of ${linked.length} linked conversations were written by a model. Past half, each generation drifts further from what people wrote; keep human-written sections on.`,
    })
  if (linked.length > 0 && germline > 0 && shareOf(germline, linked.length) < GERMLINE_SHARE_WARN)
    warnings.push({
      level: "weak",
      text: `Germline sections are only ${Math.round(shareOf(germline, linked.length) * 100)}% of this epoch. Below a tenth, the human-written anchor stops holding the persona; raise their weight.`,
    })
  if (spliceShare > 0 && pairs.length === 0)
    warnings.push({ level: "info", text: "Splicing is on, but no guest section has a conversation that opens with one question and one answer to splice in." })
  if (spliceShare > 0 && hosts.length === 0)
    warnings.push({ level: "info", text: "Splicing is on, but no host section has a conversation that ends in a settled reply to splice into." })
  for (const count of counts)
    if (count.on && count.conversations === 0) warnings.push({ level: "info", text: `Section ${count.title} is on but has no conversation for these variables.` })
  const description = read.value.description
  return {
    ok: true,
    name: document.name,
    train: document.train,
    noThink,
    ...(description === undefined ? {} : { description }),
    examples,
    origins: examples.map((example) => origins.get(example)!),
    words: GenomeTemplate.outcomeWordsOf(document as unknown as Record<string, unknown>),
    sections: counts,
    spliced: splicedExamples.length,
    duplicates,
    withoutThinking: mixed.added,
    byModel,
    germline,
    warnings,
  }
}

export const fingerprintOf = (linked: Pick<Linked, "examples" | "words">): string =>
  createHash("sha256").update(JSON.stringify({ examples: linked.examples, words: linked.words })).digest("hex")

export const linkFile = async (file: string, options: Omit<Options, "where"> = {}): Promise<Result> => {
  const opened = GenomeFiles.open(file)
  if (!opened.ok) return opened
  const linked = await link(opened.document, { ...options, ...(opened.where === undefined ? {} : { where: opened.where }) })
  return linked.ok ? linked : { ok: false, error: `${file}: ${linked.error}` }
}
