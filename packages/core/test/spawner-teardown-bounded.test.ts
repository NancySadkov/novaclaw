import { describe, expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@novaclaw/core/cross-spawn-spawner"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { KillTree } from "@novaclaw/core/util/kill-tree"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const fx = testEffect(LayerNode.compile(CrossSpawnSpawner.node))

const HOLD_MS = 4_000
const TEARDOWN_BUDGET_MS = 2_000

const holder = (pidFile: string) => `
const cp = require("node:child_process")
const fs = require("node:fs")
const gc = cp.spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), ${HOLD_MS})"], {
  stdio: ["ignore", "inherit", "inherit"],
  detached: true,
})
fs.writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid))
gc.unref()
process.exit(0)
`

describe("spawner teardown is bounded by process exit, not by pipe close", () => {
  fx.live(
    "a scope closes promptly even when a grandchild still holds the child's stdout",
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const pidFile = path.join(tmp.path, "grandchild.pid")

      let scopeCloseStartedAt = 0
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* ChildProcess.make("node", ["-e", holder(pidFile)], { stdin: "ignore" })
          yield* Effect.sleep("800 millis")
          scopeCloseStartedAt = Date.now()
        }),
      )
      const teardownMs = Date.now() - scopeCloseStartedAt

      const grandchild = Number((yield* Effect.promise(() => fs.readFile(pidFile, "utf8"))).trim())
      yield* Effect.promise(() => KillTree.killTree(grandchild))
      expect(Number.isInteger(grandchild) && grandchild > 0).toBe(true)

      expect(teardownMs).toBeLessThan(TEARDOWN_BUDGET_MS)
    }),
    20_000,
  )

  fx.live(
    "handle.kill resolves once the process is gone, not once its pipes are",
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )
      const pidFile = path.join(tmp.path, "grandchild.pid")

      const killMs = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* ChildProcess.make("node", ["-e", holder(pidFile)], { stdin: "ignore" })
          yield* Effect.sleep("800 millis")
          const started = Date.now()
          yield* handle.kill()
          return Date.now() - started
        }),
      )

      const grandchild = Number((yield* Effect.promise(() => fs.readFile(pidFile, "utf8"))).trim())
      yield* Effect.promise(() => KillTree.killTree(grandchild))
      expect(Number.isInteger(grandchild) && grandchild > 0).toBe(true)

      expect(killMs).toBeLessThan(TEARDOWN_BUDGET_MS)
    }),
    20_000,
  )
})
