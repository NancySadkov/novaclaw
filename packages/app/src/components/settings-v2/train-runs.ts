const FINISHED: ReadonlySet<string> = new Set(["succeeded", "failed", "cancelled"])

export const finishedRuns = <T extends { readonly state: string }>(runs: readonly T[] | undefined): T[] =>
  (runs ?? []).filter((run) => FINISHED.has(run.state))

export const lossText = (value: number | undefined): string | undefined => (value === undefined ? undefined : value.toFixed(value < 1 ? 3 : 2))

export const canContinue = (run: { readonly state: string; readonly adapter?: string; readonly adapterRemoved?: boolean; readonly loss?: number; readonly kind: string }): boolean =>
  FINISHED.has(run.state) &&
  (run.kind === "priming" || run.kind === "nightly" || run.kind === "continue") &&
  run.adapter !== undefined &&
  run.adapter !== "" &&
  run.adapterRemoved !== true &&
  run.loss !== undefined

export const runDetailParts = (run: { readonly adapter?: string; readonly examples?: number }): { readonly adapter?: string; readonly examples?: number } => ({
  ...(run.adapter === undefined || run.adapter === "" ? {} : { adapter: run.adapter }),
  ...(run.examples === undefined || run.examples === null ? {} : { examples: run.examples }),
})
