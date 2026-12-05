import { describe, expect, test } from "bun:test"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import type { Config } from "@/config/config"
import { readConfigStores, routeConfig, tmpdir } from "./fixture"


const PROVIDER = "clear-provisioned-probe"
const OTHER_PROVIDER = "clear-provisioned-probe-second"
const PROVIDER_URL = "http://clear-provisioned-1.test/v1"
const HOST = "clear-provisioned-1.test"
const OTHER_PROVIDER_URL = "http://clear-provisioned-2.test/v1"
const OTHER_HOST = "clear-provisioned-2.test"
const AGENT = "agt_c1ea4b0c0ffee001"
const COMMAND = "clear-provisioned-command"
const REFERENCE = "clear-provisioned-reference"

const provider = (name: string, url: string) => ({ models: { [name]: { name: "probe", url } } })

describe("clearProvisioned", () => {
  test("undoes a provisioned provider, so a later fixture cannot see it", async () => {
    const tmp = await tmpdir({ config: provider(PROVIDER, PROVIDER_URL) })

    expect((await readConfigStores()).providers).toContain(HOST)

    await tmp[Symbol.asyncDispose]()

    expect((await readConfigStores()).providers).not.toContain(HOST)

    await using next = await tmpdir()
    expect(next.path.length).toBeGreaterThan(0)
    expect((await readConfigStores()).providers).not.toContain(HOST)
  })

  test("undoes the previous provider at the head of the next provision, not only on dispose", async () => {
    const first = await tmpdir({ config: provider(PROVIDER, PROVIDER_URL) })
    expect((await readConfigStores()).providers).toContain(HOST)

    const second = await tmpdir({ config: provider(OTHER_PROVIDER, OTHER_PROVIDER_URL) })
    const during = (await readConfigStores()).providers
    expect(during).toContain(OTHER_HOST)
    expect(during).not.toContain(HOST)

    await first[Symbol.asyncDispose]()
    await second[Symbol.asyncDispose]()
    expect((await readConfigStores()).providers).toHaveLength(0)
  })

  test("undoes the provider a flat `models` map expands into, under its DERIVED id", async () => {
    const tmp = await tmpdir({
      config: { models: { "clear-provisioned-model": { url: "http://127.0.0.1:9111/v1" } } },
    })

    expect((await readConfigStores()).providers).toContain("127.0.0.1:9111")

    await tmp[Symbol.asyncDispose]()

    expect((await readConfigStores()).providers).not.toContain("127.0.0.1:9111")
  })

  test("undoes agents, commands, references and both singleton default refs", async () => {
    const tmp = await tmpdir({
      config: {
        agents: { [AGENT]: { description: "probe" } },
        commands: { [COMMAND]: { template: "probe" } },
        references: { [REFERENCE]: "/tmp/probe" },
        model: `${PROVIDER}/probe-model`,
        default_agent: AGENT,
      },
    })

    const during = await readConfigStores()
    expect(during.agents).toContain(AGENT)
    expect(during.commands).toContain(COMMAND)
    expect(during.references).toContain(REFERENCE)
    expect(during.model).toBe(`${PROVIDER}/probe-model`)
    expect(during.default_agent).toBe(AGENT)

    await tmp[Symbol.asyncDispose]()

    const after = await readConfigStores()
    expect(after.agents).not.toContain(AGENT)
    expect(after.commands).not.toContain(COMMAND)
    expect(after.references).not.toContain(REFERENCE)
    expect(after.model).toBeUndefined()
    expect(after.default_agent).toBeUndefined()
  })

  test("undoes a settings key too — the arm that already worked still does", async () => {
    const tmp = await tmpdir({ config: { folder_bookmarks: ["clear-provisioned-user"] } })
    expect((await readConfigStores()).settings).toContain("folder_bookmarks")

    await tmp[Symbol.asyncDispose]()

    expect((await readConfigStores()).settings).not.toContain("folder_bookmarks")
  })
})

describe("routeConfig", () => {
  const route = (key: string) => routeConfig({ [key]: undefined } as Partial<Config.Info>)

  const refusal = (key: string) => {
    try {
      route(key)
      return ""
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  const REFUSED: string[] = []

  test("every Config.Info key is either routed or refused BY NAME", () => {
    const keys = Object.keys(ConfigV2.Info.fields)
    expect(keys.length).toBeGreaterThan(30)
    expect(keys).toContain("models")

    expect(keys.filter((key) => refusal(key) !== "").sort()).toEqual(REFUSED)
  })

  test("refuses an unknown key with the generic, actionable message", () => {
    const message = refusal("not_a_config_key")
    expect(message).toContain(`"not_a_config_key"`)
    expect(message).toContain("teach clearProvisioned")
  })

  test("routes each key to the destination clearProvisioned removes it from", () => {
    expect(routeConfig({ models: { a: { url: "http://route-one.test/v1" } } }).providers).toEqual(["route-one.test"])
    expect(routeConfig({ agents: { a: {} } }).agents).toEqual(["a"])
    expect(routeConfig({ commands: { a: { template: "t" } } }).commands).toEqual(["a"])
    expect(routeConfig({ references: { a: "/tmp/a" } }).references).toEqual(["a"])
    expect(routeConfig({ folder_bookmarks: ["u"] }).settings).toEqual(["folder_bookmarks"])
    expect(routeConfig({ model: "p/m" }).defaults).toEqual(["model"])
    expect(routeConfig({ default_agent: "a" }).defaults).toEqual(["default_agent"])
    expect(routeConfig({ endpoint_credentials: { "http://route-two.test/v1": "sk-test" } }).credentials).toEqual([
      "http://route-two.test/v1",
    ])
    expect(routeConfig({ $schema: "https://example.com/s.json" })).toEqual({
      settings: [],
      references: [],
      providers: [],
      credentials: [],
      agents: [],
      commands: [],
      defaults: [],
    })
  })

  test("routes `models` to the DERIVED provider id, and never to a default", () => {
    const routed = routeConfig({ models: { "a-model": { url: "http://localhost:4321/v1" } } })
    expect(routed.providers).toEqual(["localhost:4321"])
    expect(routed.defaults).toEqual([])
    expect(routeConfig({ models: { lonely: {} } }).providers).toEqual(["lonely"])
  })
})
