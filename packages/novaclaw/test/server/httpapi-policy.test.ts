import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"


const it = testEffectShared(Layer.mergeAll(Database.defaultLayer, httpApiLayer))

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `novaclaw-httppolicy-${name}-`)))

interface PolicyState {
  installed: { id: string; describe: string; alwaysOn: boolean; safetyCritical: boolean; enabled: boolean }[]
  requested: string[]
  missing: string[]
  disabledButRequested: string[]
  file?: string
}

const read = (directory: string) =>
  Effect.gen(function* () {
    const res = yield* requestInDirectory("/api/policy", directory)
    expect(res.status).toBe(200)
    return JSON.parse(yield* res.text) as PolicyState
  })

const patchConfig = (directory: string, body: unknown) =>
  requestInDirectory("/config", directory, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

describe("GET /api/policy", () => {
  it.effect("lists the policies this NovaClaw actually ships, each with its own description", () =>
    Effect.gen(function* () {
      const directory = tmp("bare")
      const state = yield* read(directory)

      expect(state.installed.map((entry) => entry.id)).toEqual(["git-no-pager", "irreversible-shell"])
      expect(state.installed[0]?.describe).toContain("--no-pager")
      expect(state.installed[1]?.describe).toContain("irreversible")
      expect(state.installed.map((entry) => [entry.id, entry.safetyCritical])).toEqual([
        ["git-no-pager", false],
        ["irreversible-shell", true],
      ])
      expect(state.installed.every((entry) => entry.alwaysOn && entry.enabled)).toBe(true)

      expect(state.requested).toEqual([])
      expect(state.missing).toEqual([])
      expect(state.disabledButRequested).toEqual([])
      expect(state.file).toBeUndefined()
    }),
  )

  // 🗑️ A case stood here: the route reported what THIS folder's novaclaw.json asked for and named the file, so a user could go and edit it. A folder can no longer ask for anything (owner, 2026-09-16), and the file is gone: the route answers the INSTALLED list alone.

  // 🗑️ A case stood here: a folder asking for a policy that is NOT installed was the state in which
  // the kernel refused EVERY tool call in that folder, and a surface that could not see it left a user
  // watching each call fail with no explanation on screen. It went with the `novaclaw.json` mechanism
  // (owner, 2026-09-16) — there is no folder half of this answer any more.
})

describe("the toggle, through the route Settings actually calls", () => {
  it.instance(
    "🔴 PATCH /config switches a policy off, and GET /api/policy says so on the next read",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        expect((yield* read(test.directory)).installed.find((e) => e.id === "git-no-pager")?.enabled).toBe(true)

        const patched = yield* patchConfig(test.directory, { tool_policy: { "git-no-pager": { enabled: false } } })
        expect(patched.status).toBe(200)

        const off = yield* read(test.directory)
        const row = off.installed.find((entry) => entry.id === "git-no-pager")
        expect(row?.enabled).toBe(false)
        expect(row?.describe).toContain("--no-pager")
        expect(off.installed.find((entry) => entry.id === "irreversible-shell")?.enabled).toBe(true)

        expect(
          (yield* patchConfig(test.directory, { tool_policy: { "git-no-pager": { enabled: true } } })).status,
        ).toBe(200)
        expect((yield* read(test.directory)).installed.find((e) => e.id === "git-no-pager")?.enabled).toBe(true)
      }),
    { git: true, config: { formatter: false } },
  )

  // 🗑️ A case stood here: a folder that DECLARED a policy the user then switched off was reported
  // apart from a policy that was never installed, because the two ask for opposite fixes — install it,
  // or switch it back on — and both refuse every tool call in that folder. A folder can no longer
  // declare a policy at all (owner, 2026-09-16), so the route reports the INSTALLED list and nothing
  // else: `requested`, `missing` and `disabledButRequested` are structurally empty.
})
