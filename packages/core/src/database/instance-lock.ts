export * as InstanceLock from "./instance-lock"

import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { displayPath } from "../util/path"
import { DatabasePath } from "./db-path"

export const lockFileFor = (databaseFile: string) => `${databaseFile}.lock`

export class AnotherInstanceRunningError extends Error {
  readonly databaseFile: string
  readonly ownerPID: number
  readonly ownerStartedAt: number | undefined

  constructor(input: { readonly databaseFile: string; readonly ownerPID: number; readonly ownerStartedAt?: number }) {
    const since =
      input.ownerStartedAt === undefined
        ? ""
        : `, started ${new Date(input.ownerStartedAt).toISOString()} (${Math.round((Date.now() - input.ownerStartedAt) / 60_000)} minutes ago)`
    super(
      `Another NovaClaw is already running against this database, so this one refused to start.\n` +
        `  database: ${displayPath(input.databaseFile)}\n` +
        `  already running as: pid ${input.ownerPID}${since}\n` +
        `Two servers on one database can corrupt it, so this is refused rather than attempted.\n` +
        `Stop the instance above (Ctrl+C in its window, or \`taskkill /PID ${input.ownerPID} /T\`), ` +
        `or give this one its own database with --home <dir> (or NOVACLAW_DB=<file>).`,
    )
    this.name = "AnotherInstanceRunningError"
    this.databaseFile = input.databaseFile
    this.ownerPID = input.ownerPID
    this.ownerStartedAt = input.ownerStartedAt
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const readOwner = (path: string): { pid: number; startedAt?: number } | undefined => {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown; startedAt?: unknown }
    if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) return undefined
    return {
      pid: parsed.pid,
      ...(typeof parsed.startedAt === "number" ? { startedAt: parsed.startedAt } : {}),
    }
  } catch {
    return undefined
  }
}

export function claim(databaseFile: string = DatabasePath.path()): () => void {
  const path = lockFileFor(databaseFile)
  mkdirSync(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(path, "wx")
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), databaseFile }))
      } finally {
        closeSync(fd)
      }
      const release = () => {
        try {
          rmSync(path, { force: true })
        } catch {}
      }
      process.once("exit", release)
      return release
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const owner = readOwner(path)
      if (owner !== undefined && isAlive(owner.pid))
        throw new AnotherInstanceRunningError({
          databaseFile,
          ownerPID: owner.pid,
          ...(owner.startedAt === undefined ? {} : { ownerStartedAt: owner.startedAt }),
        })
      rmSync(path, { force: true })
    }
  }
  throw new Error(
    `could not claim ${displayPath(path)}: another process kept creating it while this one was starting`,
  )
}

export const SUPERVISED_CHILD_ENV = "NOVACLAW_SUPERVISED_CHILD"
