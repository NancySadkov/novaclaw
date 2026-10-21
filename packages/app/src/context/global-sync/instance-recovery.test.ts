import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { createInstanceRecovery } from "./instance-recovery"

describe("createInstanceRecovery", () => {
  test("registering does NOT run — the first sweep does", async () => {
    const ran: string[] = []
    const recovery = createInstanceRecovery()
    recovery.register("a", () => { ran.push("a"); return Promise.resolve() })
    recovery.register("b", () => { ran.push("b"); return Promise.resolve() })
    expect(ran).toEqual([])
    await recovery.sweep()
    expect(ran).toEqual(["a", "b"])
  })

  test("🔴 a sweep runs EVERY time — this is the whole defect", async () => {
    let count = 0
    const recovery = createInstanceRecovery()
    recovery.register("x", () => { count++; return Promise.resolve() })
    await recovery.sweep()
    await recovery.sweep()
    await recovery.sweep()
    expect(count).toBe(3)
  })

  test("🔴 a bootstrap that REJECTS is RECORDED with its name, and does not strand the others", async () => {
    const ran: string[] = []
    const recovery = createInstanceRecovery()
    recovery.register("first", () => Promise.reject(new Error("boom")))
    recovery.register("second", () => { ran.push("second"); return Promise.resolve() })
    await expect(recovery.sweep()).resolves.toBeUndefined()
    expect(ran).toEqual(["second"])
    expect(recovery.failures().map((failure) => failure.name)).toEqual(["first"])
    expect(String((recovery.failures()[0]?.error as Error)?.message)).toBe("boom")
  })

  test("a clean sweep reports no failures, and a later one replaces an earlier", async () => {
    const recovery = createInstanceRecovery()
    recovery.register("ok", () => Promise.resolve())
    await recovery.sweep()
    expect(recovery.failures()).toEqual([])
    recovery.register("bad", () => Promise.reject(new Error("later")))
    await recovery.sweep()
    expect(recovery.failures().map((failure) => failure.name)).toEqual(["bad"])
  })

  test("a bootstrap that throws SYNCHRONOUSLY is contained too", async () => {
    const ran: string[] = []
    const recovery = createInstanceRecovery()
    recovery.register("first", () => {
      throw new Error("boom")
    })
    recovery.register("second", () => { ran.push("second"); return Promise.resolve() })
    await expect(recovery.sweep()).resolves.toBeUndefined()
    expect(ran).toEqual(["second"])
    expect(recovery.failures().map((failure) => failure.name)).toEqual(["first"])
  })

  test("re-registering a name replaces it rather than running both", async () => {
    const ran: string[] = []
    const recovery = createInstanceRecovery()
    recovery.register("dup", () => { ran.push("old"); return Promise.resolve() })
    recovery.register("dup", () => { ran.push("new"); return Promise.resolve() })
    await recovery.sweep()
    expect(ran).toEqual(["new"])
    expect(recovery.names()).toEqual(["dup"])
  })
})

describe("server-sync registers its instance-scoped loaders", () => {
  const SYNC = readFileSync(path.resolve(import.meta.dir, "..", "server-sync.tsx"), "utf8")

  test("🔴 the three loaders that were stranded are registered, and none is called bare", () => {
    const registered = (source: string) =>
      [...source.matchAll(/\brecovery\.register\(\s*"([^"]+)"/g)].map((match) => match[1])
    for (const name of ["session.tags", "session.presence", "apps.persisted"]) {
      expect(registered(SYNC), `${name} is not registered for reconnect recovery`).toContain(name)
    }
    expect(registered('recovery.register(\n "apps.persisted", load)')).toEqual(["apps.persisted"])
    expect(registered("loadPersistedApps()")).toEqual([])
    expect(SYNC).not.toContain("\n  void session.loadTags()")
    expect(SYNC).not.toContain("\n  void session.loadPresence()")
  })

  test("🔴 no registration discards its own promise — the shape the sweep is blind to", () => {
    const registerCalls = (source: string) => {
      const open = "recovery.register("
      const calls: string[] = []
      let at = source.indexOf(open)
      while (at >= 0) {
        let depth = 0
        let i = at + open.length - 1
        for (; i < source.length; i++) {
          if (source[i] === "(") depth++
          else if (source[i] === ")" && --depth === 0) break
        }
        calls.push(source.slice(at, i + 1))
        at = source.indexOf(open, i + 1)
      }
      return calls
    }
    const code = SYNC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")
    const calls = registerCalls(code)
    expect(calls.length, "no recovery.register call was found — re-derive this anchor").toBeGreaterThanOrEqual(3)
    const discarded = calls.filter((call) => /=>\s*void\s/.test(call))
    expect(discarded, "a registered bootstrap discards its promise").toEqual([])
  })

  test("🔴 every sweep goes through the door that can show a person what failed", () => {
    const bare = [...SYNC.matchAll(/^(\s*)recovery\.sweep\(\)/gm)].map((match) => match[1]?.length ?? 0)
    expect(bare, "a sweep bypasses the reporting door").toEqual([])
    expect([...SYNC.matchAll(/sweepAndReport\(\)/g)].length).toBeGreaterThanOrEqual(2)
  })

  test("the sweep is wired to BOTH the first load and the reconnect BRANCH", () => {
    expect([...SYNC.matchAll(/sweepAndReport\(\)/g)].length).toBeGreaterThanOrEqual(2)

    const branch = SYNC.slice(SYNC.indexOf('=== "server.connected" || '))
    const sweepAt = branch.indexOf("sweepAndReport()")
    const queueAt = branch.indexOf("queue.push(directory)")
    expect(sweepAt, "no recovery sweep inside the server.connected branch").toBeGreaterThan(0)
    expect(queueAt, "the directory sweep this anchors to has moved — re-derive the anchor").toBeGreaterThan(0)
    expect(sweepAt, "the instance sweep must run in the same branch as the directory sweep").toBeLessThan(queueAt)
  })
})
