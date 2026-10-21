import fs from "fs/promises"
import path from "path"
import { describe, expect, test } from "bun:test"
import { Effect, Option } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Global } from "@novaclaw/core/global"
import { Npm } from "@novaclaw/core/npm"
import { tmpdir } from "./fixture/tmpdir"

const win = process.platform === "win32"

const BUDGET_MS = 60_000

const writePackage = (dir: string, pkg: Record<string, unknown>) =>
  Bun.write(
    path.join(dir, "package.json"),
    JSON.stringify({
      version: "1.0.0",
      ...pkg,
    }),
  )

const npmLayer = (cache: string) =>
  AppNodeBuilder.build(Npm.node, [[Global.node, Global.layerWith({ cache, state: path.join(cache, "state") })]])

describe("Npm.sanitize", () => {
  test("keeps normal scoped package specs unchanged", () => {
    expect(Npm.sanitize("@novaclaw/acme")).toBe("@novaclaw/acme")
    expect(Npm.sanitize("@novaclaw/acme@1.0.0")).toBe("@novaclaw/acme@1.0.0")
    expect(Npm.sanitize("prettier")).toBe("prettier")
  })

  test("handles git https specs", () => {
    const spec = "acme@git+https://git.example.test/novaclaw/acme.git"
    const expected = win ? "acme@git+https_//git.example.test/novaclaw/acme.git" : spec
    expect(Npm.sanitize(spec)).toBe(expected)
  })
})

describe("Npm.add", () => {
  test(
    "reifies when package cache directory exists without the package installed",
    async () => {
      await using tmp = await tmpdir()
      await fs.mkdir(path.join(tmp.path, "fixture-provider"))
      await writePackage(path.join(tmp.path, "fixture-provider"), {
        name: "fixture-provider",
        main: "index.js",
      })
      await Bun.write(path.join(tmp.path, "fixture-provider", "index.js"), "export const fixture = true\n")

      const spec = `fixture-provider@file:${path.join(tmp.path, "fixture-provider")}`
      await fs.mkdir(path.join(tmp.path, "cache", "packages", Npm.sanitize(spec)), { recursive: true })

      const entry = await Effect.gen(function* () {
        const npm = yield* Npm.Service
        return yield* npm.add(spec)
      }).pipe(Effect.scoped, Effect.provide(npmLayer(path.join(tmp.path, "cache"))), Effect.runPromise)

      expect(entry.entrypoint).toBeDefined()
    },
    BUDGET_MS,
  )
})

describe("Npm.install", () => {
  test("respects omit from project .npmrc", async () => {
    await using tmp = await tmpdir()

    await writePackage(tmp.path, {
      name: "fixture",
      dependencies: {
        "prod-pkg": "file:./prod-pkg",
      },
      devDependencies: {
        "dev-pkg": "file:./dev-pkg",
      },
    })
    await Bun.write(path.join(tmp.path, ".npmrc"), "omit=dev\n")
    await fs.mkdir(path.join(tmp.path, "prod-pkg"))
    await fs.mkdir(path.join(tmp.path, "dev-pkg"))
    await writePackage(path.join(tmp.path, "prod-pkg"), { name: "prod-pkg" })
    await writePackage(path.join(tmp.path, "dev-pkg"), { name: "dev-pkg" })

    await Npm.install(tmp.path)

    await expect(fs.stat(path.join(tmp.path, "node_modules", "prod-pkg"))).resolves.toBeDefined()
    await expect(fs.stat(path.join(tmp.path, "node_modules", "dev-pkg"))).rejects.toThrow()
  })
})
