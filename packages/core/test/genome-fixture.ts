import { Genome } from "../src/genome"

const isObject = (raw: unknown): raw is Record<string, unknown> => raw !== null && typeof raw === "object" && !Array.isArray(raw)

const appended = (raw: Record<string, unknown>, spelled: Record<string, unknown>): Record<string, unknown> => {
  const missing = Object.fromEntries(Object.entries(spelled).filter(([key]) => raw[key] === undefined))
  return { ...raw, ...missing }
}

export const completeSection = (raw: unknown): unknown => {
  if (!isObject(raw)) return raw
  const kind = (Genome.KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as Genome.Kind) : "other"
  return appended(raw, {
    title: typeof raw.id === "string" ? raw.id : "section",
    kind,
    on: true,
    weight: 1,
    germline: false,
    splice: kind === "skill" ? "host" : kind === "other" ? "none" : "guest",
    segments: [],
  })
}

export const complete = (raw: Record<string, unknown>): Record<string, unknown> => {
  const sections = Array.isArray(raw.sections) ? { sections: raw.sections.map(completeSection) } : {}
  return appended({ ...raw, ...sections }, {
    name: "genome",
    lineage: Genome.DEFAULT_LINEAGE,
    link: Genome.DEFAULT_LINK,
    train: Genome.DEFAULT_TRAIN,
  })
}
