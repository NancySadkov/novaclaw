import path from "path"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { NpmConfig } from "@novaclaw/core/npm-config"
import { tmpdir } from "./fixture/tmpdir"

describe("NpmConfig.load", () => {
  test("reads registry from project .npmrc", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), "registry=https://registry.example.test/\n")

    const config = await Effect.runPromise(NpmConfig.load(tmp.path))

    expect(config.registry).toBe("https://registry.example.test/")
  })

  test("reads scoped registries from project .npmrc", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), "@acme:registry=https://npm.acme.test/\n")

    const config = await Effect.runPromise(NpmConfig.load(tmp.path))

    expect(config["@acme:registry"]).toBe("https://npm.acme.test/")
  })

  test("flattens boolean and list options", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), "ignore-scripts=true\nomit[]=dev\nomit[]=optional\n")

    const config = await Effect.runPromise(NpmConfig.load(tmp.path))

    expect(config.ignoreScripts).toBe(true)
    expect(config.omit).toEqual(["dev", "optional"])
  })
})

describe("NpmConfig.registry", () => {
  test("normalizes configured registry without trailing slash", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), "registry=https://registry.example.test/\n")

    await expect(Effect.runPromise(NpmConfig.registry(tmp.path))).resolves.toBe("https://registry.example.test")
  })

  test("leaves configured registry without trailing slash unchanged", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), "registry=https://registry.example.test\n")

    await expect(Effect.runPromise(NpmConfig.registry(tmp.path))).resolves.toBe("https://registry.example.test")
  })
})

describe("NpmConfig does not rewrite this process's environment", () => {
  const armed = ["production=true", "registry=https://registry.example.test/", ""].join("\n")

  const withNodeEnv = async (pin: string | undefined, body: () => Promise<void>) => {
    const had = Object.hasOwn(process.env, "NODE_ENV")
    const original = process.env["NODE_ENV"]
    if (pin === undefined) delete process.env["NODE_ENV"]
    else process.env["NODE_ENV"] = pin
    try {
      await body()
    } finally {
      if (had) process.env["NODE_ENV"] = original as string
      else delete process.env["NODE_ENV"]
    }
  }

  test("NODE_ENV survives a config read that would otherwise set it to production", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), armed)
    await withNodeEnv("test", async () => {
      await Effect.runPromise(NpmConfig.load(tmp.path))
      expect(process.env["NODE_ENV"]).toBe("test")
    })
  })

  test("registry() is guarded too — it is the caller that actually runs in the product", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), armed)
    await withNodeEnv("test", async () => {
      expect(await Effect.runPromise(NpmConfig.registry(tmp.path))).toBe("https://registry.example.test")
      expect(process.env["NODE_ENV"]).toBe("test")
    })
  })

  test("a value that is NOT 'test' is preserved as itself, not normalised", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), armed)
    await withNodeEnv("staging", async () => {
      await Effect.runPromise(NpmConfig.load(tmp.path))
      expect(process.env["NODE_ENV"]).toBe("staging")
    })
  })

  test("CONCURRENT reads do not corrupt the restore", async () => {
    await using a = await tmpdir()
    await using b = await tmpdir()
    await Bun.write(path.join(a.path, ".npmrc"), armed)
    await Bun.write(path.join(b.path, ".npmrc"), armed)
    await withNodeEnv("test", async () => {
      await Promise.all([
        Effect.runPromise(NpmConfig.load(a.path)),
        Effect.runPromise(NpmConfig.load(b.path)),
        Effect.runPromise(NpmConfig.load(a.path)),
      ])
      expect(process.env["NODE_ENV"]).toBe("test")
    })
  })

  test("an ABSENT NODE_ENV stays absent, rather than coming back as the string 'undefined'", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, ".npmrc"), armed)
    await withNodeEnv(undefined, async () => {
      await Effect.runPromise(NpmConfig.load(tmp.path))
      expect(Object.hasOwn(process.env, "NODE_ENV")).toBe(false)
    })
  })
})
