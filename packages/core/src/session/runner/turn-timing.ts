export * as TurnTiming from "./turn-timing"

import type { SessionMessage } from "@novaclaw/schema/session-message"
import { StallLabel } from "../../util/stall-label"

type Phase = SessionMessage.TurnPhase
type SnapshotPhase = SessionMessage.SnapshotPhase
type AttemptOutcome = SessionMessage.ProviderAttemptTiming["outcome"]

export const make = (now: () => number = Date.now) => {
  const startedAt = now()
  const phases: SessionMessage.TurnPhaseTiming[] = []
  const attempts: SessionMessage.ProviderAttemptTiming[] = []
  const open = new Map<Phase, number[]>()
  const openSnapshotDetails = new Map<SnapshotPhase, Array<{ phase: number; detail: number }>>()
  let firstTokenRecorded = false
  const labels: Array<() => void> = []

  const begin = (phase: Phase) => {
    const leaveLabel = StallLabel.enterPhase(`turn ${phase}`)
    const at = now()
    phases.push({ phase, startedAt: at })
    labels.push(leaveLabel)
    const index = phases.length - 1
    const indexes = open.get(phase) ?? []
    indexes.push(index)
    open.set(phase, indexes)
    let closed = false
    return () => {
      if (closed) return
      closed = true
      leaveLabel()
      phases[index] = { ...phases[index]!, completedAt: now() }
      const current = open.get(phase)
      const position = current?.indexOf(index) ?? -1
      if (position >= 0) current!.splice(position, 1)
      if (current?.length === 0) open.delete(phase)
    }
  }
  const start = (phase: Phase) => {
    begin(phase)
  }
  const end = (phase: Phase): SessionMessage.TurnPhaseTiming | undefined => {
    const indexes = open.get(phase)
    const index = indexes?.pop()
    if (index === undefined) return undefined
    labels[index]?.()
    phases[index] = { ...phases[index]!, completedAt: now() }
    if (indexes?.length === 0) open.delete(phase)
    return phases[index]
  }
  const discard = (phase: Phase): void => {
    const indexes = open.get(phase)
    const index = indexes?.pop()
    if (index === undefined) return
    labels[index]?.()
    labels.splice(index, 1)
    phases.splice(index, 1)
    if (indexes?.length === 0) open.delete(phase)
    for (const [key, list] of open) {
      const shifted = list.map((value) => (value > index ? value - 1 : value))
      open.set(key, shifted)
    }
  }
  const openSnapshotPhase = (): number | undefined => {
    let newest: number | undefined
    for (const name of ["snapshot", "snapshot-before", "snapshot-after"] as const) {
      const index = open.get(name)?.at(-1)
      if (index !== undefined && (newest === undefined || index > newest)) newest = index
    }
    return newest
  }
  const detailStart = (detail: SnapshotPhase) => {
    const phase = openSnapshotPhase()
    if (phase === undefined) return
    const details = [...(phases[phase]?.details ?? []), { phase: detail, startedAt: now() }]
    phases[phase] = { ...phases[phase]!, details }
    const indexes = openSnapshotDetails.get(detail) ?? []
    indexes.push({ phase, detail: details.length - 1 })
    openSnapshotDetails.set(detail, indexes)
  }
  const detailEnd = (detail: SnapshotPhase) => {
    const indexes = openSnapshotDetails.get(detail)
    const index = indexes?.pop()
    if (!index) return
    const details = [...(phases[index.phase]?.details ?? [])]
    details[index.detail] = { ...details[index.detail]!, completedAt: now() }
    phases[index.phase] = { ...phases[index.phase]!, details }
    if (indexes?.length === 0) openSnapshotDetails.delete(detail)
  }
  const annotate = (phase: Phase, info: SessionMessage.TurnPhaseRecall): void => {
    const index = phases.findLastIndex((record) => record.phase === phase)
    if (index < 0) return
    phases[index] = { ...phases[index]!, recall: info }
  }
  const queued = () => start("scheduler-wait")
  const admitted = () => end("scheduler-wait")
  const attemptStarted = (attempt: number) => {
    firstTokenRecorded = false
    start("provider-prefill")
    attempts.push({ attempt, dispatchedAt: now(), outcome: "running" })
  }
  const firstToken = (): number | undefined => {
    if (firstTokenRecorded) return undefined
    firstTokenRecorded = true
    end("provider-prefill")
    start("generation")
    const current = attempts.at(-1)
    if (current === undefined) return undefined
    const at = now()
    attempts[attempts.length - 1] = { ...current, firstTokenAt: at }
    return current.dispatchedAt === undefined ? undefined : Math.max(0, at - current.dispatchedAt)
  }
  const attemptSettled = (attempt: number, outcome: AttemptOutcome) => {
    end("provider-prefill")
    end("generation")
    const index = attempts.findLastIndex((item) => item.attempt === attempt)
    if (index < 0) return
    attempts[index] = { ...attempts[index]!, completedAt: now(), outcome }
  }
  const read = (completed: boolean): SessionMessage.TurnTiming => {
    if (completed) for (const leaveLabel of labels) leaveLabel()
    return readTiming(completed)
  }
  const readTiming = (completed: boolean): SessionMessage.TurnTiming => ({
    startedAt,
    ...(completed ? { completedAt: now() } : {}),
    phases: phases.map((phase) => ({
      ...phase,
      ...(phase.details ? { details: phase.details.map((detail) => ({ ...detail })) } : {}),
    })),
    providerAttempts: attempts.map((attempt) => ({ ...attempt })),
  })
  const live = () => read(false)
  const snapshot = () => read(true)

  return {
    discard,
    annotate,
    start,
    begin,
    end,
    detailStart,
    detailEnd,
    queued,
    admitted,
    attemptStarted,
    firstToken,
    attemptSettled,
    live,
    snapshot,
  }
}

export type Recorder = ReturnType<typeof make>

export const prefillMs = (timing: SessionMessage.TurnTiming): number =>
  (timing.phases ?? [])
    .filter((phase) => phase.phase === "provider-prefill")
    .reduce((total, phase) => total + Math.max(0, (phase.completedAt ?? phase.startedAt) - phase.startedAt), 0)

export const prefillMsAt = (timing: SessionMessage.TurnTiming, at: number): number =>
  (timing.phases ?? [])
    .filter((phase) => phase.phase === "provider-prefill")
    .reduce((total, phase) => total + Math.max(0, (phase.completedAt ?? at) - phase.startedAt), 0)
