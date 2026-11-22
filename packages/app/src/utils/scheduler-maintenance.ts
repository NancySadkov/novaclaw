type Phase = { readonly phase: string; readonly startedAt: number; readonly completedAt?: number }

export type MaintenancePhase = "compaction" | "exit-review" | "nudge-judge" | "tool-summary"

const MAINTENANCE: Record<MaintenancePhase, { readonly label: string; readonly title: string }> = {
  compaction: { label: "compacting", title: "A compaction pass is running for this session." },
  "exit-review": {
    label: "reviewing exit",
    title: "The agent asked to exit; its own model is judging, on its own seat, whether the work is done.",
  },
  "nudge-judge": {
    label: "judging nudge",
    title: "Its own model is checking, on its own seat, whether a nudge applies to this session.",
  },
  "tool-summary": {
    label: "summarizing output",
    title: "Its own model is shortening a large tool output before the agent reads it.",
  },
}

const isMaintenance = (phase: string): phase is MaintenancePhase => phase in MAINTENANCE

export interface SchedulerMaintenance {
  readonly phase: MaintenancePhase
  readonly startedAt: number
  readonly label: string
  readonly title: string
}

export const openMaintenance = (phases: readonly Phase[] | undefined): SchedulerMaintenance | undefined => {
  const open = phases?.findLast((candidate) => candidate.completedAt === undefined && isMaintenance(candidate.phase))
  if (open === undefined || !isMaintenance(open.phase)) return undefined
  return { phase: open.phase, startedAt: open.startedAt, ...MAINTENANCE[open.phase] }
}
