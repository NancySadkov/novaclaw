
export type StatusDotTone = "healthy" | "unreachable" | "unknown"

export const STATUS_DOT_CLASS: Record<StatusDotTone, string> = {
  healthy: "bg-icon-success-base",
  unreachable: "bg-icon-critical-base",
  unknown: "bg-border-weak-base",
}

export function statusDotTone(input: { readonly serverHealth: boolean | undefined }): StatusDotTone {
  if (input.serverHealth === false) return "unreachable"
  if (input.serverHealth === undefined) return "unknown"
  return "healthy"
}
