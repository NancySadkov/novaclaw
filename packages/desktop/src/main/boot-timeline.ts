
export const BOOT_PHASES = [
  "electron-ready",
  "window-shown",
  "sidecar-start",
  "sidecar-spawned",
  "sidecar-health",
  "renderer-interactive",
  "shell-ready",
  "client-connected",
  "first-chat-token",
] as const

export type BootPhase = (typeof BOOT_PHASES)[number]

export const PHASE_TRACK: Readonly<Record<BootPhase, "main" | "renderer">> = {
  "electron-ready": "main",
  "window-shown": "main",
  "sidecar-start": "main",
  "sidecar-spawned": "main",
  "sidecar-health": "main",
  "renderer-interactive": "renderer",
  "shell-ready": "renderer",
  "client-connected": "renderer",
  "first-chat-token": "renderer",
}

export interface ProcessMemory {
  readonly kind: string
  readonly pid: number
  readonly workingSetBytes: number
}

export interface BootMark {
  readonly phase: BootPhase
  readonly elapsedMs: number
  readonly memory: readonly ProcessMemory[]
}

export interface BootTimelineOptions {
  readonly now: () => number
  readonly processStartedAt: number
  readonly memory: () => readonly ProcessMemory[]
}

export interface BootTimeline {
  readonly mark: (phase: BootPhase) => BootMark | undefined
  readonly marks: () => readonly BootMark[]
  readonly summary: () => BootSummary
}

export interface BootSummary {
  readonly marks: readonly BootMark[]
  readonly missing: readonly BootPhase[]
  readonly deltasMs: Readonly<Partial<Record<BootPhase, number>>>
}

export function createBootTimeline(options: BootTimelineOptions): BootTimeline {
  const taken: BootMark[] = []
  const seen = new Set<BootPhase>()

  const mark = (phase: BootPhase): BootMark | undefined => {
    if (seen.has(phase)) return undefined
    seen.add(phase)
    const entry: BootMark = {
      phase,
      elapsedMs: Math.round(Math.max(0, options.now() - options.processStartedAt)),
      memory: options.memory(),
    }
    taken.push(entry)
    return entry
  }

  const summary = (): BootSummary => {
    const ordered = [...taken].sort((a, b) => a.elapsedMs - b.elapsedMs)
    const deltasMs: Partial<Record<BootPhase, number>> = {}
    const previousOnTrack = new Map<string, number>()
    for (const entry of ordered) {
      const track = PHASE_TRACK[entry.phase]
      const previous = previousOnTrack.get(track)
      if (previous !== undefined) deltasMs[entry.phase] = entry.elapsedMs - previous
      previousOnTrack.set(track, entry.elapsedMs)
    }
    return {
      marks: ordered,
      missing: BOOT_PHASES.filter((phase) => !seen.has(phase)),
      deltasMs,
    }
  }

  return { mark, marks: () => [...taken], summary }
}

export function formatMark(mark: BootMark): string {
  const memory = mark.memory
    .map((entry) => `${entry.kind}=${Math.round(entry.workingSetBytes / 1024 / 1024)}MB`)
    .join(" ")
  return `boot phase=${mark.phase} elapsed=${mark.elapsedMs}ms${memory ? ` ${memory}` : ""}`
}

export function formatSummary(summary: BootSummary): string {
  const reached = summary.marks
    .map((mark) => `${mark.phase}[${PHASE_TRACK[mark.phase]}]=${mark.elapsedMs}ms`)
    .join(" ")
  const missing = summary.missing.length > 0 ? ` missing=${summary.missing.join(",")}` : ""
  return `boot summary ${reached}${missing}`
}
