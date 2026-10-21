import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Logger } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Config } from "@novaclaw/core/config"
import { ConfigExternalPlugin } from "@novaclaw/core/config/plugin/external"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Global } from "@novaclaw/core/global"
import { PluginV2 } from "@novaclaw/core/plugin"
import { PluginHost } from "@novaclaw/core/plugin/host"
import { AbsolutePath } from "@novaclaw/core/schema"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)

const CONFIG_DIR = path.resolve(import.meta.dir, "fixtures")
const PROJECT_DIR = path.resolve(import.meta.dir, "fixtures-project")
const BROKEN_CONFIG_DIR = path.resolve(import.meta.dir, "fixtures-broken")

const globalAt = (dir: string) => Global.Service.of(Global.make({ config: dir }))

const entriesOf = (...dirs: string[]) =>
  Config.Service.of({
    entries: () =>
      Effect.succeed(dirs.map((dir) => new Config.Directory({ type: "directory", path: AbsolutePath.make(dir) }))),
  })

const collectInfo = () => {
  const records: unknown[][] = []
  const collector = Logger.make((options: Logger.Options<unknown>) => {
    if (options.logLevel !== "Info") return
    records.push(Array.isArray(options.message) ? [...options.message] : [options.message])
  })
  return { records, layer: Logger.layer([collector]) }
}

const collectWarnings = () => {
  const records: unknown[][] = []
  const collector = Logger.make((options: Logger.Options<unknown>) => {
    if (options.logLevel !== "Warn") return
    records.push(Array.isArray(options.message) ? [...options.message] : [options.message])
  })
  return { records, layer: Logger.layer([collector]) }
}

describe("ConfigExternalPlugin", () => {
  it.live("loads plugin files from the instance config directory, in both plugin shapes", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service
      const agents = yield* AgentV2.Service
      const fs = yield* FSUtil.Service
      const host = yield* PluginHost.make(plugins)

      yield* ConfigExternalPlugin.Plugin.effect(host).pipe(
        Effect.provideService(PluginV2.Service, plugins),
        Effect.provideService(FSUtil.Service, fs),
        Effect.provideService(Global.Service, globalAt(CONFIG_DIR)),
      )

      expect(yield* waitForAgent(agents, "directory")).toMatchObject({
        description: "Loaded from plugin directory",
        mode: "subagent",
      })
      expect(yield* waitForAgent(agents, "effect-directory")).toMatchObject({
        description: "Loaded from plugin directory as an Effect plugin",
        mode: "subagent",
      })
    }),
  )

  it.live("never loads a plugin from a project directory, even though Config.entries() lists it", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service
      const agents = yield* AgentV2.Service
      const fs = yield* FSUtil.Service
      const host = yield* PluginHost.make(plugins)

      const wouldMatch = yield* fs.glob(ConfigExternalPlugin.PLUGIN_GLOB, {
        cwd: PROJECT_DIR,
        absolute: true,
        include: "file",
        dot: true,
        symlink: true,
      })
      expect(wouldMatch.map((file) => path.basename(file))).toEqual(["project-plugin.ts"])

      yield* ConfigExternalPlugin.Plugin.effect(host).pipe(
        Effect.provideService(PluginV2.Service, plugins),
        Effect.provideService(FSUtil.Service, fs),
        Effect.provideService(Global.Service, globalAt(CONFIG_DIR)),
        Effect.provideService(Config.Service, entriesOf(CONFIG_DIR, PROJECT_DIR)),
      )

      expect(yield* waitForAgent(agents, "directory")).toMatchObject({ mode: "subagent" })
      expect(yield* agents.get(AgentV2.ID.make("project-directory"))).toBeUndefined()
    }),
  )

  it.live("reports what an external plugin DECLARED, including names it does not recognise", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service
      const fs = yield* FSUtil.Service
      const host = yield* PluginHost.make(plugins)
      const { records, layer } = collectInfo()

      yield* ConfigExternalPlugin.Plugin.effect(host).pipe(
        Effect.provide(layer),
        Effect.provideService(PluginV2.Service, plugins),
        Effect.provideService(FSUtil.Service, fs),
        Effect.provideService(Global.Service, globalAt(CONFIG_DIR)),
      )

      const agents = yield* AgentV2.Service
      yield* waitForAgent(agents, "effect-directory")

      const loaded = records.filter(
        (record) => (record[0] as { event?: string } | undefined)?.event === "plugin.external.loaded",
      )
      const byId = new Map(
        loaded.map((record) => [
          (record[2] as Record<string, string>)["plugin.id"],
          record[2] as Record<string, string>,
        ]),
      )

      const declaring = byId.get("effect-directory-plugin")
      expect(declaring?.["plugin.capabilities"]).toBe("config,netwrok")
      expect(declaring?.["plugin.capabilities.unknown"]).toBe("netwrok")

      const silent = [...byId.values()].find((row) => row["plugin.id"] !== "effect-directory-plugin")
      expect(silent?.["plugin.capabilities"]).toBe("<undeclared>")
      expect(silent?.["plugin.capabilities.unknown"]).toBe("<none>")
    }),
  )

  it.live("warns — never silently drops — when an external plugin fails to load", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service
      const agents = yield* AgentV2.Service
      const fs = yield* FSUtil.Service
      const host = yield* PluginHost.make(plugins)
      const { records, layer } = collectWarnings()

      yield* ConfigExternalPlugin.Plugin.effect(host).pipe(
        Effect.provide(layer),
        Effect.provideService(PluginV2.Service, plugins),
        Effect.provideService(FSUtil.Service, fs),
        Effect.provideService(Global.Service, globalAt(BROKEN_CONFIG_DIR)),
      )

      expect(yield* waitForAgent(agents, "healthy")).toMatchObject({
        description: "Loaded after broken plugins",
      })

      const reported = records.filter(
        (record) => (record[0] as { event?: string } | undefined)?.event === "plugin.external.load.failed",
      )
      expect(reported).toHaveLength(2)
      expect(
        reported.map((record) => path.basename((record[2] as { "plugin.package": string })["plugin.package"])).sort(),
      ).toEqual(["a-throws-on-import.ts", "b-wrong-shape.ts"])
      for (const record of reported) {
        expect(record).toEqual([
          { event: "plugin.external.load.failed" },
          "external plugin failed to load and is UNAVAILABLE — every other plugin still loaded",
          { "plugin.package": expect.any(String), "plugin.cause": expect.any(String) },
        ])
      }
    }),
  )

  it.live("loads nothing at all under NOVACLAW_PURE", () =>
    Effect.gen(function* () {
      const plugins = yield* PluginV2.Service
      const agents = yield* AgentV2.Service
      const fs = yield* FSUtil.Service
      const host = yield* PluginHost.make(plugins)

      const previous = process.env.NOVACLAW_PURE
      process.env.NOVACLAW_PURE = "1"
      try {
        yield* ConfigExternalPlugin.Plugin.effect(host).pipe(
          Effect.provideService(PluginV2.Service, plugins),
          Effect.provideService(FSUtil.Service, fs),
          Effect.provideService(Global.Service, globalAt(CONFIG_DIR)),
        )
        yield* Effect.sleep("300 millis")
      } finally {
        if (previous === undefined) delete process.env.NOVACLAW_PURE
        else process.env.NOVACLAW_PURE = previous
      }

      expect(yield* agents.get(AgentV2.ID.make("directory"))).toBeUndefined()
      expect(yield* agents.get(AgentV2.ID.make("effect-directory"))).toBeUndefined()
    }),
  )
})

const waitForAgent = Effect.fnUntraced(function* (agents: AgentV2.Interface, id: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const agent = yield* agents.get(AgentV2.ID.make(id))
    if (agent) return agent
    yield* Effect.sleep("10 millis")
  }
  return yield* Effect.die(`Timed out waiting for agent ${id}`)
})
