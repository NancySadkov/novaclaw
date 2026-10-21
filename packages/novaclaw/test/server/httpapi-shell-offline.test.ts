import { afterAll, describe, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import { Effect, Exit, Layer } from "effect"
import type { HttpClientResponse } from "effect/unstable/http"
import { Offline } from "@novaclaw/core/offline"
import { TestInstance } from "../fixture/fixture"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"

const it = testEffectShared(httpApiLayer)

const OFFLINE_PATH = "/shell/offline"

type OfflineStatus = { enabled: boolean; active: number; total: number; layers: { active: boolean }[] }
const json = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(Effect.map((value) => value as OfflineStatus))

const tmpConfigDir = (content?: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shell-offline-"))
  if (content !== undefined) fs.writeFileSync(path.join(dir, "novaclaw.jsonc"), content)
  return dir
}

const offlineBuildsFor = async <A, E>(layer: Layer.Layer<A, E, never>) => {
  const before = Offline.serviceBuilds()
  const exit = await Effect.runPromiseExit(Effect.scoped(Layer.build(layer)))
  return { cost: Offline.serviceBuilds() - before, exit }
}

afterAll(() => Offline.resetPolicy())

describe("shell/offline HttpApi", () => {
  test("the serve graph holds exactly one Offline service", async () => {
    const one = await offlineBuildsFor(httpApiLayer)
    expect(Exit.isSuccess(one.exit)).toBe(true)
    expect(one.cost).toBe(1)

    const two = await offlineBuildsFor(
      Layer.mergeAll(
        httpApiLayer,
        Offline.layerWith({ configDir: tmpConfigDir(), env: {}, dbFile: path.join(os.tmpdir(), "no-such", "x.db") }),
      ),
    )
    expect(Exit.isSuccess(two.exit)).toBe(true)
    expect(two.cost).toBe(2)
    Offline.resetPolicy()
  }, 60_000)

  it.instance(`GET ${OFFLINE_PATH} reads the live policy ref, not the policy sources`, () =>
    Effect.gen(function* () {
      const tmp = yield* TestInstance

      const cold = yield* requestInDirectory(OFFLINE_PATH, tmp.directory)
      expect(cold.status).toBe(200)
      const coldBody = yield* json(cold)
      expect(coldBody.enabled).toBe(false)
      expect(coldBody.active).toBe(0)
      expect(coldBody.total).toBe(7)

      const dir = tmpConfigDir(
        `{ "offline": true, "providers": { "spark": { "api": { "url": "http://192.168.178.40:8000/v1" } } } }`,
      )
      yield* Effect.scoped(Layer.build(Offline.layerWith({ configDir: dir, env: {}, dbFile: path.join(dir, "no.db") })))
      fs.rmSync(dir, { recursive: true, force: true })

      const hot = yield* requestInDirectory(OFFLINE_PATH, tmp.directory)
      expect(hot.status).toBe(200)
      const hotBody = yield* json(hot)
      expect(hotBody.enabled).toBe(true)
      expect(hotBody.active).toBe(6)
      expect(hotBody.layers.slice(0, 6).every((layer) => layer.active)).toBe(true)
      expect(hotBody.layers[6]!.active).toBe(false)
    }).pipe(Effect.ensuring(Effect.sync(() => Offline.resetPolicy()))),
  )
})
