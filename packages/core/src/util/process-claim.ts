export * as ProcessClaim from "./process-claim"

import { uptime } from "node:os"

export interface Claim {
  readonly pid: number
  readonly startedAt: number
}

export const BOOT_SLACK_MS = 60_000

export const bootedAt = (now: number = Date.now(), upSeconds: number = uptime()): number => now - upSeconds * 1000

export const pidAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export const mine = (): Claim => ({ pid: process.pid, startedAt: Date.now() })

export const held = (
  claim: Claim,
  probe: { readonly alive: (pid: number) => boolean; readonly bootedAt: number } = {
    alive: pidAlive,
    bootedAt: bootedAt(),
  },
): boolean => claim.startedAt >= probe.bootedAt - BOOT_SLACK_MS && probe.alive(claim.pid)
