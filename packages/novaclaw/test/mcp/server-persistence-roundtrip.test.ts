import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Config } from "@/config/config"
import { MCP } from "../../src/mcp/index"
import { testEffect } from "../lib/effect"


const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-mcp-persist-"))

const MAIN_DB = path.join(TMP, "main.db")
const DECOY_DB = path.join(TMP, "decoy.db")
const SERVICE_DB = path.join(TMP, "service.db")

afterAll(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    /* ignore */
  }
})

type McpEntry = Parameters<MCP.Interface["persist"]>[1]

const entry = (value: Record<string, unknown>) => value as unknown as McpEntry

const overDatabase = <A, E>(root: LayerNode.Node<A, E, any>, file: string) =>
  LayerNode.compile(root, [[Database.node, Database.layerFromPath(file)]])

const writeThrough = <A>(file: string, use: (mcp: MCP.Interface) => Effect.Effect<A>) =>
  Effect.runPromise(
    MCP.Service.use(use).pipe(Effect.scoped, Effect.provide(overDatabase(MCP.node, file)), Effect.orDie),
  )

const serversAfterRestart = (file: string) =>
  Effect.runPromise(
    Config.Service.use((cfg) => cfg.getGlobal()).pipe(
      Effect.map((info) => info.mcp?.servers ?? {}),
      Effect.scoped,
      Effect.provide(overDatabase(Config.node, file)),
      Effect.orDie,
    ),
  )

const REMOTE = { type: "remote", url: "https://example.com/mcp", oauth: false }

describe("MCP server persistence", () => {
  test("a persisted server survives a rebuild of the whole service graph", async () => {
    await writeThrough(MAIN_DB, (mcp) => mcp.persist("survivor", entry(REMOTE)))

    const servers = await serversAfterRestart(MAIN_DB)
    expect(servers["survivor"]).toBeDefined()
    expect(servers["survivor"]).toMatchObject({ type: "remote", url: "https://example.com/mcp" })
  }, 60_000)

  test("does not survive when the write lands in a different store (negative control)", async () => {
    await writeThrough(MAIN_DB, (mcp) =>
      mcp.persist("control", entry({ ...REMOTE, url: "https://control.example.com/mcp" })),
    )

    const servers = await serversAfterRestart(DECOY_DB)
    expect(servers["control"]).toBeUndefined()
  }, 60_000)

  test("adding two servers keeps the first — the settings key is patch-merged, not replaced", async () => {
    await writeThrough(MAIN_DB, (mcp) =>
      Effect.gen(function* () {
        yield* mcp.persist("first", entry(REMOTE))
        yield* mcp.persist("second", entry({ ...REMOTE, url: "https://second.example.com/mcp" }))
      }),
    )

    const servers = await serversAfterRestart(MAIN_DB)
    expect(Object.keys(servers)).toEqual(expect.arrayContaining(["first", "second"]))
  }, 60_000)
})

const it = testEffect(overDatabase(MCP.node, SERVICE_DB))

describe("MCP add/connect/disconnect write through to the store", () => {
  it.instance(
    "add persists the server even when the connection fails, and the switch position outlives it",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service

        const added = yield* mcp.add("toggled", entry({ type: "remote", url: "not-a-url", oauth: false }))
        const result = added.status
        const status = "status" in result ? result : result["toggled"]
        expect(status?.status).toBe("failed")

        let servers = yield* Effect.promise(() => serversAfterRestart(SERVICE_DB))
        expect(servers["toggled"]).toMatchObject({ type: "remote", url: "not-a-url", disabled: false })

        yield* mcp.disconnect("toggled")
        servers = yield* Effect.promise(() => serversAfterRestart(SERVICE_DB))
        expect(servers["toggled"]).toMatchObject({ disabled: true })

        yield* mcp.connect("toggled")
        servers = yield* Effect.promise(() => serversAfterRestart(SERVICE_DB))
        expect(servers["toggled"]).toMatchObject({ disabled: false })
      }),
    60_000,
  )
})
