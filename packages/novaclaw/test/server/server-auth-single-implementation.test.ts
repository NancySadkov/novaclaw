import { afterEach, describe, expect, test } from "bun:test"
import { Context, Effect, Layer, Option, Redacted } from "effect"
import { Flag } from "@novaclaw/core/flag/flag"
import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { ServerAuth as Instance, Config as InstanceAuthConfig } from "../../src/server/auth"
import { ServerAuth as Shared, Config as SharedAuthConfig } from "@novaclaw/server/auth"
import type { Info as SharedInfo } from "@novaclaw/server/auth"


const original = {
  flagPassword: Flag.NOVACLAW_SERVER_PASSWORD,
  flagUsername: Flag.NOVACLAW_SERVER_USERNAME,
  envPassword: process.env.NOVACLAW_SERVER_PASSWORD,
  envUsername: process.env.NOVACLAW_SERVER_USERNAME,
}

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

afterEach(() => {
  ServerLaunchCredential.clear()
  Flag.NOVACLAW_SERVER_PASSWORD = original.flagPassword
  Flag.NOVACLAW_SERVER_USERNAME = original.flagUsername
  restoreEnv("NOVACLAW_SERVER_PASSWORD", original.envPassword)
  restoreEnv("NOVACLAW_SERVER_USERNAME", original.envUsername)
})

const INSTANCE_OWNED = new Set([
  "ServerAuth", // the module's own `export * as ServerAuth from "./auth"` self-barrel
  "Config", // its own Context key — see claim 2
  "header", // its own env fallback — see claim 3
  "headers",
])

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

const CONFIG_SHAPE_IS_SHARED_INFO: Exact<Context.Service.Shape<typeof InstanceAuthConfig>, SharedInfo> = true

const readBothConfigs = async (credential: { readonly password?: string; readonly username?: string }) => {
  ServerLaunchCredential.clear()
  ServerLaunchCredential.set(credential)
  const instance = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* InstanceAuthConfig
    }).pipe(Effect.provide(InstanceAuthConfig.defaultLayer)),
  )
  const shared = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* SharedAuthConfig
    }).pipe(Effect.provide(SharedAuthConfig.defaultLayer)),
  )
  return { instance, shared }
}

const CREDENTIAL_SHAPES: readonly { readonly password?: string; readonly username?: string }[] = [
  {},
  { password: "secret" },
  { username: "kit" },
  { password: "secret", username: "kit" },
  { password: "", username: "" },
]

const basic = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`

describe("ServerAuth absorption", () => {
  test("declares no export of its own beyond the tag and the two header builders", () => {
    const reExported = Object.keys(Instance)
      .filter((name) => !INSTANCE_OWNED.has(name))
      .sort()

    expect(reExported).toEqual(["authorized", "effective", "headerFrom", "headersFrom", "required", "resolve"])
  })

  test("re-exports the shared implementation rather than redeclaring it", () => {
    const record = Instance as unknown as Record<string, unknown>
    const shared = Shared as unknown as Record<string, unknown>
    const drifted = Object.keys(Instance)
      .filter((name) => !INSTANCE_OWNED.has(name))
      .filter((name) => record[name] !== shared[name])

    expect(drifted).toEqual([])
  })

  test("distinguishes a shared binding from a separate one", () => {
    expect(Instance.header).not.toBe(Shared.header)
    expect(Instance.headers).not.toBe(Shared.headers)
    expect(Instance.Config).not.toBe(Shared.Config)
  })

  test("carries the instance tag shape as exactly the shared Info type", () => {
    expect(CONFIG_SHAPE_IS_SHARED_INFO).toBe(true)
  })
})

describe("ServerAuth config tags", () => {
  test("resolve independently from one merged context", async () => {
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const instance = yield* InstanceAuthConfig
        const shared = yield* SharedAuthConfig
        return [instance.username, shared.username]
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            InstanceAuthConfig.layer({ password: Option.some("instance-secret"), username: "instance-user" }),
            SharedAuthConfig.layer({ password: Option.some("server-secret"), username: "server-user" }),
          ),
        ),
      ),
    )

    expect(seen).toEqual(["instance-user", "server-user"])
    expect(new Set(seen).size).toBe(2)
  })

  test("collapse to a single value when one key is provisioned twice", async () => {
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* SharedAuthConfig
        const second = yield* SharedAuthConfig
        return [first.username, second.username]
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            SharedAuthConfig.layer({ password: Option.some("instance-secret"), username: "instance-user" }),
            SharedAuthConfig.layer({ password: Option.some("server-secret"), username: "server-user" }),
          ),
        ),
      ),
    )

    expect(new Set(seen).size).toBe(1)
  })

  test.each([...CREDENTIAL_SHAPES])(
    "read the credential %o to the same value on both tags",
    async (credential: { readonly password?: string; readonly username?: string }) => {
      const { instance, shared } = await readBothConfigs(credential)

      expect(instance).toEqual(shared)
    },
  )

  test("read different credentials to different values", async () => {
    const first = await readBothConfigs({ password: "one", username: "kit" })
    const second = await readBothConfigs({ password: "two", username: "bob" })

    expect(first.instance).not.toEqual(second.instance)
    expect(first.shared).not.toEqual(second.shared)
    expect(first.instance).toEqual(first.shared)
    expect(second.instance).toEqual(second.shared)
  })
})

describe("ServerAuth header sources", () => {
  test("read the Flag snapshot on the instance and process.env in the shared module", () => {
    Flag.NOVACLAW_SERVER_PASSWORD = "flag-secret"
    Flag.NOVACLAW_SERVER_USERNAME = "flag-user"
    process.env.NOVACLAW_SERVER_PASSWORD = "env-secret"
    process.env.NOVACLAW_SERVER_USERNAME = "env-user"

    expect(Instance.header()).toBe(basic("flag-user", "flag-secret"))
    expect(Shared.header()).toBe(basic("env-user", "env-secret"))
  })

  test("diverge in both directions when only one source is set", () => {
    Flag.NOVACLAW_SERVER_PASSWORD = undefined
    process.env.NOVACLAW_SERVER_PASSWORD = "env-secret"
    expect(Instance.header()).toBeUndefined()
    expect(Shared.header()).toBe(basic("novaclaw", "env-secret"))

    Flag.NOVACLAW_SERVER_PASSWORD = "flag-secret"
    delete process.env.NOVACLAW_SERVER_PASSWORD
    expect(Instance.header()).toBe(basic("novaclaw", "flag-secret"))
    expect(Shared.header()).toBeUndefined()
  })

  test("agree on every input once BOTH fields are supplied explicitly", () => {
    Flag.NOVACLAW_SERVER_PASSWORD = "flag-secret"
    Flag.NOVACLAW_SERVER_USERNAME = "flag-user"
    process.env.NOVACLAW_SERVER_PASSWORD = "env-secret"
    process.env.NOVACLAW_SERVER_USERNAME = "env-user"

    for (const credentials of [
      { password: "p", username: "bob" },
      { password: "pass:with:colons", username: "bob" },
      { password: "p", username: "" },
    ]) {
      expect(Instance.header(credentials)).toBe(Shared.header(credentials))
      expect(Instance.headers(credentials)).toEqual(Shared.headers(credentials))
    }
  })

  test("still consult their own source for whichever field the caller omits", () => {
    Flag.NOVACLAW_SERVER_PASSWORD = "flag-secret"
    Flag.NOVACLAW_SERVER_USERNAME = "flag-user"
    process.env.NOVACLAW_SERVER_PASSWORD = "env-secret"
    process.env.NOVACLAW_SERVER_USERNAME = "env-user"

    expect(Instance.header({ password: "p" })).toBe(basic("flag-user", "p"))
    expect(Shared.header({ password: "p" })).toBe(basic("env-user", "p"))

    expect(Instance.header({ username: "bob" })).toBe(basic("bob", "flag-secret"))
    expect(Shared.header({ username: "bob" })).toBe(basic("bob", "env-secret"))
  })
})

describe("ServerAuth request decision", () => {
  const config: SharedInfo = { password: Option.some("secret"), username: "alice" }

  test("stored runtime token outranks the launcher default", () => {
    const result = Shared.resolve(config, "rotated")

    expect(result.source).toBe("stored")
    expect(result.config.password).toEqual(Option.some("rotated"))
    expect(Shared.authorized({ username: "alice", password: Redacted.make("secret") }, result.config)).toBe(false)
    expect(Shared.authorized({ username: "alice", password: Redacted.make("rotated") }, result.config)).toBe(true)
  })

  test("launcher default is used only when no stored token exists, then the server is open", () => {
    expect(Shared.resolve(config, null).source).toBe("launcher")
    expect(Shared.resolve({ password: Option.none(), username: "alice" }, null)).toEqual({
      config: { password: Option.none(), username: "alice" },
      source: "open",
    })
  })

  test("accepts the configured username and password", () => {
    expect(Shared.required(config)).toBe(true)
    expect(Shared.authorized({ username: "alice", password: Redacted.make("secret") }, config)).toBe(true)
  })

  test("rejects a wrong password", () => {
    expect(Shared.authorized({ username: "alice", password: Redacted.make("wrong") }, config)).toBe(false)
  })

  test("rejects a wrong username", () => {
    expect(Shared.authorized({ username: "novaclaw", password: Redacted.make("secret") }, config)).toBe(false)
  })

  test("requires no auth when the password is unset or empty", () => {
    expect(Shared.required({ password: Option.none(), username: "alice" })).toBe(false)
    expect(Shared.required({ password: Option.some(""), username: "alice" })).toBe(false)
    expect(
      Shared.authorized(
        { username: "alice", password: Redacted.make("") },
        { password: Option.none(), username: "alice" },
      ),
    ).toBe(false)
  })
})
