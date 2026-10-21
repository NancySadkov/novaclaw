import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  folderSubstitutedNotice,
  workerRetryDelayMs,
} from "./execution"

test("the production HTTP graph routes admitted drains through the worker executor", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../server/routes/instance/httpapi/server.ts", import.meta.url)),
    "utf8",
  )
  expect(source).toContain("Layer.provide(SessionExecutionWorker.defaultLayer)")
  expect(source).not.toContain("Layer.provide(SessionExecutionLocal.defaultLayer)")
})

test("a stopped session settles the durable rows of jobs whose process died with it", () => {
  const execution = readFileSync(fileURLToPath(new URL("./execution.ts", import.meta.url)), "utf8")
  expect(execution).toContain("yield* BashJobs.interruptSessions(database.db, [String(sessionID)])")
  expect(execution).toContain("return (yield* BashJobs.interruptSessions(database.db, [String(sessionID)])) > 0")
})

test("a drain refuses an archived session, so a late wake cannot resurrect it", () => {
  const execution = readFileSync(fileURLToPath(new URL("./execution.ts", import.meta.url)), "utf8")
  expect(execution).toContain("if (stored.time?.archived !== undefined) return")
})

test("worker recovery starts at two seconds and doubles to a ten-minute ceiling", () => {
  expect([1, 2, 3, 4].map(workerRetryDelayMs)).toEqual([2_000, 4_000, 8_000, 16_000])
  expect(workerRetryDelayMs(20)).toBe(600_000)
  expect(workerRetryDelayMs(200)).toBe(600_000)
})

test("the folder-substitution notice names BOTH folders and says work continues", () => {
  const notice = folderSubstitutedNotice("D:\work\project", "C:\data\scratch\ses_1")
  expect(notice).toContain("D:\work\project")
  expect(notice).toContain("C:\data\scratch\ses_1")
  expect(notice).toContain("Your work continues")
})

test("a seat kept for a lost worker's successor is evicted when the drain ends without one", () => {
  const execution = readFileSync(fileURLToPath(new URL("./execution.ts", import.meta.url)), "utf8")
  expect(execution).toContain("seatRetained = SessionWorkerDeviceBridge.retainsSeat(exited)")
  expect(execution).toContain(
    'Effect.suspend(() => (seatRetained ? scheduler.evict(sessionID, "exited") : Effect.void))',
  )
})
