
export const HOST_COMMIT_WARN_PCT = 75

export const COMMIT_FLOOR_PCT = 90

export interface PressureLine {
  readonly level: "warning" | "FLOOR"
  readonly text: string
}

export function pressureLine(pct: number | undefined, warnAt: number): PressureLine | undefined {
  if (pct === undefined) return undefined
  if (pct >= COMMIT_FLOOR_PCT)
    return { level: "FLOOR", text: `host commit FLOOR — peaked ${pct}% while this unit ran` }
  if (pct < warnAt) return undefined
  const note = warnAt === HOST_COMMIT_WARN_PCT ? "" : ` (this unit's line is ${warnAt}%, not ${HOST_COMMIT_WARN_PCT}%)`
  return { level: "warning", text: `host commit warning — peaked ${pct}% while this unit ran${note}` }
}
