/*
 * The gene map: debug information compiled from a genome, kept beside the LoRA trained from it.
 *
 * An epoch is to a genome what a binary is to source: linked, shuffled, spliced and flattened, with
 * no trace of which gene a line came from. The gene map is the symbol table that survives linking,
 * the way DWARF or a PDB sits beside a binary. It lists the genes that were switched on for this run
 * (any set: every genome has its own, and a gene switched off simply is not there) and, for every
 * line of the epoch in order, the genes that line was linked from.
 *
 * It is written next to the epoch as <run>.genemap.json, travels to the training box with it, and the
 * trainer keeps it in the adapter's folder as genemap.json. A model server that reports gene
 * contributions (see gene-statistics.ts) reads it there instead of the raw genome, which it never
 * sees: it tells the server which training examples belong to which gene name.
 */
export * as GeneMap from "./gene-map"

export const FORMAT = "novaclaw.genemap/1"
export const FILE_SUFFIX = ".genemap.json"
export const ADAPTER_FILE = "genemap.json"

export interface Place {
  readonly gene: string
  readonly conversation: number
}

export interface Origin {
  readonly genes: readonly string[]
  readonly at: readonly Place[]
  readonly noThink?: true
}

export interface Gene {
  readonly name: string
  readonly title: string
  readonly kind: string
  readonly examples: number
}

export interface Document {
  readonly format: typeof FORMAT
  readonly genome: string
  readonly epoch: string
  readonly genes: readonly Gene[]
  readonly examples: ReadonlyArray<{ readonly genes: readonly string[]; readonly no_think?: true }>
}

export const of = (input: {
  readonly genome: string
  readonly epoch: string
  readonly sections: ReadonlyArray<{ readonly id: string; readonly title: string; readonly kind: string; readonly on: boolean }>
  readonly origins: readonly Origin[]
}): Document => {
  const counts = new Map<string, number>()
  for (const origin of input.origins) for (const gene of new Set(origin.genes)) counts.set(gene, (counts.get(gene) ?? 0) + 1)
  return {
    format: FORMAT,
    genome: input.genome,
    epoch: input.epoch,
    genes: input.sections
      .filter((section) => section.on)
      .map((section) => ({
        name: section.id,
        title: section.title,
        kind: section.kind,
        examples: counts.get(section.id) ?? 0,
      })),
    examples: input.origins.map((origin) => ({ genes: origin.genes, ...(origin.noThink === true ? { no_think: true as const } : {}) })),
  }
}

export const fileFor = (epochFile: string): string => `${epochFile.replace(/\.jsonl$/, "")}${FILE_SUFFIX}`

export const text = (document: Document): string => `${JSON.stringify(document)}\n`
