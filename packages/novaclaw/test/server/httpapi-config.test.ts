import { afterEach, describe, expect } from "bun:test"
import { Server } from "../../src/server/server"
import { Effect } from "effect"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"

function app() {
  return Server.Default().app
}

const tmpdirEffect = (options: Parameters<typeof tmpdir>[0]) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("config HttpApi", () => {
  it.live(
    "serves config update through the default server app",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({ config: { formatter: false } })

      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/config", {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              "x-novaclaw-directory": tmp.path,
            },
            body: JSON.stringify({ folder_bookmarks: ["patched-user"], formatter: false }),
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        folder_bookmarks: ["patched-user"],
        formatter: false,
      })
      const persisted = yield* Effect.promise(() =>
        Promise.resolve(app().request("/config", { headers: { "x-novaclaw-directory": tmp.path } })),
      )
      expect(persisted.status).toBe(200)
      expect(yield* Effect.promise(() => persisted.json())).toMatchObject({
        folder_bookmarks: ["patched-user"],
        formatter: false,
      })

      const face = "C:\\Users\\nangl\\.local\\share\\novaclaw\\scratch\\geryon\\face.png"
      const agentPatch = yield* Effect.promise(() => Promise.resolve(app().request("/config", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-novaclaw-directory": tmp.path },
        body: JSON.stringify({ agents: { agt_9e1203000000c0de: { avatar: face } } }),
      })))
      expect(agentPatch.status).toBe(200)
      expect(yield* Effect.promise(() => agentPatch.json())).toMatchObject({
        agents: { agt_9e1203000000c0de: { avatar: "novaclaw-home:/data/scratch/geryon/face.png" } },
      })
    }),
  )

  it.live(
    "serves config with active provider model status",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({
        config: {
          formatter: false,
          models: {
            "gpt-4o": { url: "http://omniroute.test/v1" },
          },
        },
      })

      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/config", {
            headers: {
              "x-novaclaw-directory": tmp.path,
            },
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        models: {
          "gpt-4o": { url: "http://omniroute.test/v1" },
        },
      })
    }),
  )
})
