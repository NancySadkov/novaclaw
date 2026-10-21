
export const GUARD_STALE_MS = 15_000

export interface GuardRecord {
  readonly pid: number
  readonly beatMs: number
}

export function parseGuardRecord(text: string): GuardRecord | undefined {
  const [pidText, beatText] = text.trim().split(/\s+/)
  const pid = Number(pidText)
  const beatMs = Number(beatText)
  if (!Number.isFinite(pid) || pid <= 0) return undefined
  if (!Number.isFinite(beatMs) || beatMs <= 0) return undefined
  return { pid, beatMs }
}

export function isStandingGuard(
  text: string,
  now: number,
  isAlive: (pid: number) => boolean,
  staleMs: number = GUARD_STALE_MS,
): boolean {
  const record = parseGuardRecord(text)
  if (!record) return false
  if (!isAlive(record.pid)) return false
  return Math.abs(now - record.beatMs) < staleMs
}
