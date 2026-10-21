export * as StartupFault from "./startup-fault"

import { isRecord } from "./record"

export type Fault = {
  readonly message: string
  readonly detail?: string
}

export const STATUS = 503

export const HEADER = "x-novaclaw-fault"

export function render(fault: Fault): { readonly degraded: true; readonly fault: Fault } {
  return { degraded: true, fault }
}

export function read(body: unknown): Fault | undefined {
  if (!isRecord(body)) return undefined
  if (body.degraded !== true) return undefined
  const fault = body.fault
  if (!isRecord(fault)) return undefined
  const message = fault.message
  if (typeof message !== "string" || message.trim().length === 0) return undefined
  const detail = fault.detail
  return typeof detail === "string" && detail.length > 0 ? { message, detail } : { message }
}

export function describe(fault: Fault): string {
  const detail = fault.detail
  return detail === undefined || detail.trim().length === 0 ? fault.message : `${fault.message}\n${detail}`
}
