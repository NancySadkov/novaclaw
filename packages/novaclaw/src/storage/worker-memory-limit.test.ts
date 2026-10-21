import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { configuredWorkerLimitBytes } from "./worker-budget"


const MIB = 1024 * 1024

const code = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      const t = line.trimStart()
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*")
    })
    .join("\n")

describe("the ceiling is OFF unless the owner opts in", () => {
  test("an unset instance has NO ceiling", () => {
    expect(configuredWorkerLimitBytes(undefined)).toBeUndefined()
    expect(configuredWorkerLimitBytes({})).toBeUndefined()
    expect(configuredWorkerLimitBytes({ storage: {} })).toBeUndefined()
    expect(configuredWorkerLimitBytes({ storage: { max_database_mib: 2048 } })).toBeUndefined()
  })

  test("ZERO means off, so turning it off in Settings is a value and not a deletion", () => {
    expect(configuredWorkerLimitBytes({ storage: { worker_memory_limit_mib: 0 } })).toBeUndefined()
  })

  test("a nonsense value is off, never a zero-byte ceiling", () => {
    for (const bad of [-1, 1.5, Number.NaN, "2048", null, {}]) {
      expect(configuredWorkerLimitBytes({ storage: { worker_memory_limit_mib: bad } })).toBeUndefined()
    }
  })

  test("an opted-in instance gets exactly the number it asked for", () => {
    expect(configuredWorkerLimitBytes({ storage: { worker_memory_limit_mib: 2048 } })).toBe(2048 * MIB)
    expect(configuredWorkerLimitBytes({ storage: { worker_memory_limit_mib: 8192 } })).toBe(8192 * MIB)
  })

  test("the resolver is not fooled by a stored value that is not a config object", () => {
    for (const junk of [null, 4, "storage", [], true]) {
      expect(configuredWorkerLimitBytes(junk)).toBeUndefined()
    }
  })
})

describe("both readers resolve the one configured limit, and neither derives one from host size", () => {
  const watcher = code(path.join(import.meta.dir, "worker-watch.ts"))
  const executor = code(path.join(import.meta.dir, "..", "session-worker", "execution.ts"))

  test("the supervisor's spawn decision reads the store through the resolver", () => {
    expect(executor, "the supervisor call moved — re-point this test, do not delete it").toContain(
      "configuredWorkerLimitBytes(yield* settings.all())",
    )
  })

  test("the fleet watcher's warning reads the same resolver", () => {
    expect(watcher, "the watcher call moved — re-point this test, do not delete it").toContain(
      "configuredWorkerLimitBytes(stored)",
    )
  })

  test("no ceiling is derived from host memory anywhere any more", () => {
    for (const [name, source] of [
      ["execution.ts", executor],
      ["worker-watch.ts", watcher],
    ] as const) {
      expect(source, `${name} derives a limit from host size again`).not.toContain("workerMemoryLimitBytes")
      expect(source, `${name} derives a limit from host size again`).not.toContain("defaultMemoryLimitBytes")
    }
  })

  test("the watcher really does disable the per-worker line when nothing is configured", () => {
    expect(watcher).toContain("configuredWorkerLimitBytes(stored) ?? Number.POSITIVE_INFINITY")
  })

  test("the supervisor still treats an absent limit as unenforced", () => {
    const supervisor = code(path.join(import.meta.dir, "..", "session-worker", "supervisor.ts"))
    expect(supervisor).toContain("if (limitBytes === undefined || done || interruptRequested || !ready) return")
  })

  test("the ratchets above are not vacuous", () => {
    const oldDerivation = "memoryLimitBytes: workerMemoryLimitBytes(command.workerPath),"
    expect(/workerMemoryLimitBytes/.test(oldDerivation)).toBe(true)
    expect(/configuredWorkerLimitBytes\(yield\* settings\.all\(\)\)/.test(oldDerivation)).toBe(false)
    expect(/Number\.POSITIVE_INFINITY/.test("configuredWorkerLimitBytes(stored)")).toBe(false)
  })
})
