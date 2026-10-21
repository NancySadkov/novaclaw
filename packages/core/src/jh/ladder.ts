export * as JhLadder from "./ladder"


export type Stage = "tweak" | "analyze" | "targeted_fix" | "rewrite"

export interface LadderState {
  readonly sig: string
  readonly count: number
  readonly stage: Stage
  readonly rewrites: number
}

export function next(
  prev: LadderState | undefined,
  input: { readonly sig: string; readonly scoreImproved: boolean },
): LadderState {
  const { sig, scoreImproved } = input
  if (!prev || prev.sig !== sig || scoreImproved) {
    return { sig, count: 1, stage: "tweak", rewrites: prev?.rewrites ?? 0 }
  }
  if (prev.stage === "rewrite") {
    return { sig, count: 1, stage: "tweak", rewrites: prev.rewrites + 1 }
  }
  const count = prev.count + 1
  const rewrites = prev.rewrites
  if (count <= 3) return { sig, count, stage: "tweak", rewrites }
  if (count === 4) return { sig, count, stage: "analyze", rewrites }
  if (count === 5) return { sig, count, stage: "targeted_fix", rewrites }
  if (rewrites === 0) return { sig, count, stage: "rewrite", rewrites }
  return { sig, count: 1, stage: "tweak", rewrites }
}
