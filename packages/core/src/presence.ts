export * as Presence from "./presence"

import fs from "node:fs"
import fsp from "node:fs/promises"
import { displayPath } from "./util/path"


export type Answer = "present" | "absent" | "unreadable"

export const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"])

export const fromErrno = (code: string | undefined): "absent" | "unreadable" =>
  code !== undefined && ABSENT_CODES.has(code) ? "absent" : "unreadable"

export const evidenceOf = (answer: Answer): "subject" | "instrument" =>
  answer === "unreadable" ? "instrument" : "subject"

export interface Reading {
  readonly answer: Answer
  readonly code?: string
  readonly isFile?: boolean
  readonly isDirectory?: boolean
  readonly bytes?: number
}

const fromStat = (stat: fs.Stats): Reading => ({
  answer: "present",
  isFile: stat.isFile(),
  isDirectory: stat.isDirectory(),
  bytes: stat.size,
})

const fromError = (error: unknown): Reading => {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined
  const answer = fromErrno(code)
  return answer === "absent" ? { answer } : { answer, ...(code === undefined ? {} : { code }) }
}

export const read = (target: string): Reading => {
  try {
    return fromStat(fs.statSync(target))
  } catch (error) {
    return fromError(error)
  }
}

export const readAsync = async (target: string): Promise<Reading> => {
  try {
    return fromStat(await fsp.stat(target))
  } catch (error) {
    return fromError(error)
  }
}

export const probe = (target: string): Answer => read(target).answer

export const isConfirmedAbsent = (target: string): boolean => probe(target) === "absent"

export const isPresent = (target: string): boolean => probe(target) === "present"

export const couldNotRead = (target: string, reading: Reading): string =>
  `I could not read ${displayPath(target)} (${reading.code ?? "the check itself failed"}), so I cannot tell whether it is still there`
