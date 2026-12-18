import * as Genome from "./genome"
import * as GenomeRandom from "./random"
import * as Segment from "./segment"
import { GenomeTemplate } from "./template"

export interface Options {
  readonly name: string
  readonly seed: number
}

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const nameOf = (item: unknown): string | undefined => {
  if (!isObject(item)) return undefined
  if (typeof item.name === "string") return item.name
  return isObject(item.function) && typeof item.function.name === "string" ? item.function.name : undefined
}

const byName = (left: readonly unknown[], right: readonly unknown[], random: GenomeRandom.Random): unknown[] => {
  const rightByName = new Map(right.flatMap((item) => (nameOf(item) === undefined ? [] : [[nameOf(item)!, item] as const])))
  const leftNames = new Set(left.map(nameOf))
  const merged = left.map((item) => {
    const name = nameOf(item)
    const other = name === undefined ? undefined : rightByName.get(name)
    return other === undefined || GenomeRandom.coin(random) ? item : other
  })
  return [...merged, ...right.filter((item) => !leftNames.has(nameOf(item)))]
}

const either = <T>(left: T, right: T, random: GenomeRandom.Random): T =>
  right === undefined ? left : left === undefined ? right : GenomeRandom.coin(random) ? left : right

const visceralsOf = (left: unknown, right: unknown, random: GenomeRandom.Random): unknown => {
  if (!isObject(left) || !isObject(right)) return either(left, right, random)
  const builtinLeft = isObject(left.builtin) ? left.builtin : {}
  const builtinRight = isObject(right.builtin) ? right.builtin : {}
  const flags = [...new Set([...Object.keys(builtinLeft), ...Object.keys(builtinRight)])]
  const builtin = Object.fromEntries(flags.map((flag) => [flag, either(builtinLeft[flag], builtinRight[flag], random)]))
  const listOf = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : [])
  return {
    ...left,
    builtin,
    custom: byName(listOf(left.custom), listOf(right.custom), random),
    tools: byName(listOf(left.tools), listOf(right.tools), random),
  }
}

const unique = (segments: readonly Segment.Segment[]): Segment.Segment[] => {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = JSON.stringify(Segment.turnsOf(segment))
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export const locusOf = (segment: Segment.Segment): string => {
  const content = Segment.firstMateOf(segment)
  return content !== undefined && content.trim() !== ""
    ? `ask:${content.trim().toLowerCase().replace(/\s+/g, " ")}`
    : `whole:${JSON.stringify(Segment.turnsOf(segment))}`
}

type Locus = { left: Segment.Segment[]; right: Segment.Segment[] }

const lociOf = (left: readonly Segment.Segment[], right: readonly Segment.Segment[]): Locus[] => {
  const loci = new Map<string, Locus>()
  const place = (segment: Segment.Segment, side: keyof Locus) => {
    const key = locusOf(segment)
    const locus = loci.get(key) ?? { left: [], right: [] }
    locus[side].push(segment)
    loci.set(key, locus)
  }
  for (const segment of left) place(segment, "left")
  for (const segment of right) place(segment, "right")
  return [...loci.values()]
}

const inherited = (locus: Locus, germline: boolean, random: GenomeRandom.Random): Segment.Segment[] => {
  if (locus.left.length > 0 && locus.right.length > 0) return GenomeRandom.coin(random) ? locus.left : locus.right
  if (germline) return [...locus.left, ...locus.right]
  return GenomeRandom.coin(random) ? [...locus.left, ...locus.right] : []
}

const childSection = (left: Genome.Section, right: Genome.Section, random: GenomeRandom.Random): Genome.Section => {
  const base = { ...left, on: left.on && right.on, weight: Math.round(((left.weight + right.weight) / 2) * 100) / 100 }
  const germline = left.germline || right.germline
  if (!germline && left.kind === "skill") return { ...base, segments: [...(GenomeRandom.coin(random) ? left : right).segments] }
  const picked = unique(lociOf(left.segments, right.segments).flatMap((locus) => inherited(locus, germline, random)))
  if (germline) return { ...base, germline: true, segments: picked }
  const fallback = unique([...left.segments.slice(0, 1), ...right.segments.slice(0, 1)])
  return { ...base, segments: picked.length === 0 ? fallback : picked }
}

const withChildName = (variables: readonly unknown[], name: string): unknown[] => {
  const named = variables.some((variable) => nameOf(variable) === GenomeTemplate.YOU)
  const renamed = variables.map((variable) =>
    nameOf(variable) === GenomeTemplate.YOU && isObject(variable) ? { ...variable, value: name } : variable,
  )
  return named ? renamed : [{ name: GenomeTemplate.YOU, value: name }, ...renamed]
}

export const parentOf = (document: Genome.Document): Genome.Parent => ({
  name: document.name,
  generation: document.lineage.generation,
  fingerprint: Genome.fingerprintOfDocument(document),
})

export const recombine = (left: Genome.Document, right: Genome.Document, options: Options): Genome.Document => {
  const random = GenomeRandom.seeded(`recombine:${options.seed}:${Genome.fingerprintOfDocument(left)}:${Genome.fingerprintOfDocument(right)}`)
  const rightSections = new Map(right.sections.map((section) => [section.id, section]))
  const leftIds = new Set(left.sections.map((section) => section.id))
  const sections = [
    ...left.sections.map((section) => {
      const other = rightSections.get(section.id)
      return other === undefined ? section : childSection(section, other, random)
    }),
    ...right.sections.filter((section) => !leftIds.has(section.id)),
  ]
  const variables = withChildName(byName(left.variables ?? [], right.variables ?? [], random), options.name)
  const systemPrompt = either(left.system_prompt, right.system_prompt, random)
  const viscerals = visceralsOf(left.viscerals, right.viscerals, random)
  const tools = byName(left.tools ?? [], right.tools ?? [], random)
  return {
    format: Genome.FORMAT,
    name: options.name,
    description: `Child of ${left.name} and ${right.name}.`,
    lineage: {
      generation: Math.max(left.lineage.generation, right.lineage.generation) + 1,
      parents: [parentOf(left), parentOf(right)],
    },
    link: left.link,
    train: left.train,
    variables,
    ...(systemPrompt === undefined ? {} : { system_prompt: systemPrompt }),
    ...(viscerals === undefined ? {} : { viscerals }),
    ...(tools.length === 0 ? {} : { tools }),
    sections,
  }
}
