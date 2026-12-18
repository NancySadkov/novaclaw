import type { GenomeDocument, GenomeSection } from "./dialog-genome"

export interface GenomeParts {
  readonly header?: Omit<GenomeDocument, "sections">
  readonly genes?: GenomeSection[]
  readonly removed?: string[]
}

const headerOf = (document: GenomeDocument): Omit<GenomeDocument, "sections"> => {
  const { sections: _sections, ...header } = document
  return header
}

export const genomeChanges = (before: GenomeDocument, after: GenomeDocument): GenomeParts => {
  const was = new Map((before.sections ?? []).map((section) => [section.id, JSON.stringify(section)]))
  const genes = (after.sections ?? []).filter((section) => was.get(section.id) !== JSON.stringify(section))
  const kept = new Set((after.sections ?? []).map((section) => section.id))
  const removed = [...was.keys()].filter((id) => !kept.has(id))
  const header = JSON.stringify(headerOf(before)) === JSON.stringify(headerOf(after)) ? undefined : headerOf(after)
  return { ...(header === undefined ? {} : { header }), ...(genes.length === 0 ? {} : { genes }), ...(removed.length === 0 ? {} : { removed }) }
}

export const nothingChanged = (parts: GenomeParts) => parts.header === undefined && parts.genes === undefined && parts.removed === undefined
