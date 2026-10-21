import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const read = (...segments: string[]) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ...segments), "utf8")

const server = read("src", "server", "routes", "instance", "httpapi", "server.ts")
const execution = read("src", "session-worker", "execution.ts")

const releaseRunsOnEveryExit = (source: string) => {
  const collapsed = source.replace(/\s+/g, " ")
  const release = collapsed.indexOf("releaseWorker()")
  if (release < 0) return false
  const start = collapsed.lastIndexOf("Effect.ensuring(", release)
  if (start < 0) return false
  const open = collapsed.indexOf("(", start)
  let depth = 0
  for (let i = open; i < collapsed.length; i++) {
    if (collapsed[i] === "(") depth++
    else if (collapsed[i] === ")") {
      depth--
      if (depth === 0) return release < i
    }
  }
  return false
}

describe("the instance graph carries the fleet watcher", () => {
  test("the node is in the list, not merely imported", () => {
    expect(server).toContain("WorkerWatch.node,")
  })

  test("it is imported from the module that owns the tick", () => {
    expect(server).toContain('from "@/storage/worker-watch"')
  })
})

describe("a worker's registration matches its life", () => {
  test("execution admission runs before a process can start", () => {
    expect(execution).toContain('from "./admission"')
    expect(execution).toContain("return yield* workerAdmission.run(")
    expect(execution.indexOf("workerAdmission.run")).toBeLessThan(execution.indexOf("SessionWorkerSupervisor.spawn"))
  })

  test("execution registers the spawned worker", () => {
    expect(execution).toContain("WorkerRegistry.register(")
    expect(execution).toContain("pid: spawned.value.pid")
  })

  test("🔴 the release is wired to EVERY exit, not just the happy one", () => {
    expect(releaseRunsOnEveryExit(execution)).toBe(true)
  })

  test("NEGATIVE CONTROL: the reader would notice if the release went away", () => {
    expect(releaseRunsOnEveryExit("Effect.ensuring(Effect.sync(() => { releaseWorker() }))")).toBe(true)
    expect(releaseRunsOnEveryExit("Effect.onInterrupt(() => { releaseWorker() })")).toBe(false)
    expect(releaseRunsOnEveryExit("outcome = yield* Effect.promise(() => spawned.value.result)")).toBe(false)
    expect(
      releaseRunsOnEveryExit("Effect.ensuring(driveState.unpin(sessionID)) ; somethingElse() ; releaseWorker()"),
    ).toBe(false)
  })
})
