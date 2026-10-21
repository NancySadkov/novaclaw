export * as NovaHealth from "./nova-health"

import { displayPath } from "./util/path"


export type Status = "problem" | "warning" | "unknown" | "ok"

const RANK: Record<Status, number> = { problem: 0, warning: 1, unknown: 2, ok: 3 }

export interface Signal {
  readonly id: string
  readonly label: string
  readonly status: Status
  readonly detail?: string
  readonly action?: string
}

export const worst = (signals: readonly Signal[]): Status => {
  if (signals.length === 0) return "unknown"
  return signals.reduce<Status>((acc, signal) => (RANK[signal.status] < RANK[acc] ? signal.status : acc), "ok")
}

export const headline = (signals: readonly Signal[]): string => {
  const overall = worst(signals)
  if (overall === "ok") return "Everything looks healthy."
  const counted = (status: Status) => signals.filter((signal) => signal.status === status).length
  if (overall === "problem") {
    const n = counted("problem")
    return `${n} thing${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} attention.`
  }
  if (overall === "warning") {
    const n = counted("warning")
    return `${n} thing${n === 1 ? "" : "s"} worth a look.`
  }
  const n = counted("unknown")
  return `${n} check${n === 1 ? "" : "s"} could not run, so this is incomplete.`
}


export const fromPressure = (input: {
  readonly level: "ok" | "warning" | "floor" | "unknown"
  readonly detail?: string
}): Signal => ({
  id: "storage",
  label: "Memory and disk",
  status: input.level === "floor" ? "problem" : input.level === "warning" ? "warning" : input.level,
  ...(input.detail === undefined ? {} : { detail: input.detail }),
  ...(input.level === "floor" || input.level === "warning"
    ? { action: "Close some applications, or stop a local model you are not using." }
    : {}),
})

export const fromDatabase = (input: {
  readonly status: "ok" | "damaged" | "unknown"
  readonly detail?: string
}): Signal => ({
  id: "database",
  label: "Conversation store",
  status: input.status === "damaged" ? "problem" : input.status,
  ...(input.detail === undefined ? {} : { detail: input.detail }),
  ...(input.status === "damaged" ? { action: "Run the repair — it rebuilds indexes without deleting anything." } : {}),
})

export const fromCredentials = (input: { readonly unreadable: number; readonly notice?: string }): Signal => {
  if (input.unreadable === 0) return { id: "credentials", label: "Stored secrets", status: "ok" }
  return {
    id: "credentials",
    label: "Stored secrets",
    status: "problem",
    ...(input.notice === undefined ? {} : { detail: input.notice }),
    action:
      "Reconnect affected accounts or replace their credentials; restore an identity backup in Community settings.",
  }
}

export const fromConfigDocument = (input: {
  readonly unreadable: readonly { readonly path: string; readonly notice: string }[]
}): Signal => {
  if (input.unreadable.length === 0) return { id: "config-document", label: "Config file", status: "ok" }
  const [first] = input.unreadable
  const rest = input.unreadable.length - 1
  return {
    id: "config-document",
    label: "Config file",
    status: "problem",
    detail:
      `${displayPath(first!.path)} could not be read — ${first!.notice}. Nothing in it was applied` +
      `${rest > 0 ? `, and ${rest} other document${rest === 1 ? " is" : "s are"} in the same state` : ""}.`,
    action: "Fix the file and restart, or delete it and configure from Settings.",
  }
}

export const fromProvider = (input: {
  readonly name: string
  readonly verdict: "ok" | "unreachable" | "blocked" | "unknown"
  readonly detail?: string
}): Signal => ({
  id: `provider:${input.name}`,
  label: `Model provider — ${input.name}`,
  status: input.verdict === "unreachable" ? "problem" : input.verdict === "blocked" ? "warning" : input.verdict,
  ...(input.detail === undefined ? {} : { detail: input.detail }),
  ...(input.verdict === "unreachable"
    ? { action: "Check the endpoint address, or that the machine serving it is running." }
    : input.verdict === "blocked"
      ? { detail: "Offline mode is on, so this provider is not contacted.", action: undefined }
      : {}),
})

export const fromScheduler = (state: "idle" | "starting" | "ready" | "unavailable" | undefined): Signal => {
  if (state === undefined)
    return { id: "scheduler", label: "Scheduled runs", status: "unknown", detail: "Could not read the scheduler." }
  if (state === "unavailable")
    return {
      id: "scheduler",
      label: "Scheduled runs",
      status: "problem",
      detail: "Scheduled work is not being started, so scheduled work will not run.",
      action: "Restart the app; if it persists, check the error log in Debug.",
    }
  if (state === "ready") return { id: "scheduler", label: "Scheduled runs", status: "ok" }
  return { id: "scheduler", label: "Scheduled runs", status: "unknown", detail: "Still starting." }
}

export const fromModel = (input: {
  readonly name: string | undefined
  readonly tools: boolean | undefined
  readonly vision?: boolean
}): Signal => {
  if (input.name === undefined || input.tools === undefined)
    return {
      id: "model",
      label: "Model",
      status: "unknown",
      detail: input.name === undefined ? "No model is selected." : `Nothing is known about ${input.name}.`,
      ...(input.name === undefined ? { action: "Choose a model in Settings." } : {}),
    }
  if (!input.tools)
    return {
      id: "model",
      label: "Model",
      status: "problem",
      detail: `${input.name} does not support tools, so agents can only chat — they cannot read files or run commands.`,
      action: "Choose a tool-capable model in Settings.",
    }
  return { id: "model", label: "Model", status: "ok", detail: input.name }
}

export const NAMED_CAPABILITY_ROWS: ReadonlySet<string> = new Set(["schedule-scheduler"])

export const fromCapability = (name: string): Signal => ({
  id: `capability:${name}`,
  label: `Optional feature — ${name.replace(/-/g, " ")}`,
  status: "problem",
  detail: "This feature failed to start. The rest of NovaClaw is unaffected.",
  action: "Open Developer mode → Debug → Optional capabilities to see why, and to retry it.",
})