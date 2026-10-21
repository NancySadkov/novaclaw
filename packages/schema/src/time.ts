
export type Input = number | string | Date | { readonly epochMillis: unknown }

export function toEpochMillis(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string") {
    if (value.trim() === "") return undefined
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  if (value instanceof Date) {
    const parsed = value.getTime()
    return Number.isFinite(parsed) ? parsed : undefined
  }
  if (typeof value !== "object" || value === null) return undefined
  const parsed = (value as { readonly epochMillis?: unknown }).epochMillis
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined
}

export function toDate(value: unknown): Date | undefined {
  const millis = toEpochMillis(value)
  if (millis === undefined) return undefined
  const date = new Date(millis)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export function toISOString(value: unknown): string | undefined {
  return toDate(value)?.toISOString()
}

export function elapsedMillis(started: unknown, ended: unknown): number | undefined {
  const start = toEpochMillis(started)
  const end = toEpochMillis(ended)
  return start === undefined || end === undefined ? undefined : end - start
}
