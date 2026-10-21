import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { serviceUse } from "@novaclaw/core/effect/service-use"
import path from "path"
import os from "os"
import { mergeDeep } from "remeda"
import { Global } from "@novaclaw/core/global"
import { Flag } from "@novaclaw/core/flag/flag"
import { InstallationLocal, InstallationVersion } from "@novaclaw/core/installation/version"
import { existsSync } from "fs"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ConfigSeedStartup } from "@novaclaw/core/config-seed-startup"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { isRecord } from "@/util/record"
import { FSUtil } from "@novaclaw/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { Context, Duration, Effect, Exit, Fiber, Layer, Option } from "effect"
import { EffectFlock } from "@novaclaw/core/util/effect-flock"
import { containsPath, type InstanceContext } from "../project/instance-context"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigPermission } from "@novaclaw/core/config/permission"
import type { DeepMutable } from "@novaclaw/core/schema"
import { InvalidError } from "@novaclaw/core/config/error"
import { ConfigCommand } from "./command"
import { ConfigManaged } from "./managed"
import { ConfigParse } from "./parse"
import { ConfigPaths } from "./paths"
import { ConfigVariable } from "./variable"
import { Npm } from "@novaclaw/core/npm"
import { Log } from "@novaclaw/schema/log"

function mergeConfig(target: Info, source: Info): Info {
  return mergeDeep(target, source) as Info
}

function mergeConfigConcatArrays(target: Info, source: Info): Info {
  const merged = mergeConfig(target, source)
  if (target.permissions && source.permissions) {
    merged.permissions = [...target.permissions, ...source.permissions]
  }
  return merged
}

function normalizeLoadedConfig(data: unknown) {
  if (!isRecord(data)) return data
  const copy = { ...data }
  const hadLegacy = "theme" in copy || "keybinds" in copy || "tui" in copy || "lsp" in copy
  if (!hadLegacy) return copy
  delete copy.theme
  delete copy.keybinds
  delete copy.tui
  delete copy.lsp
  return copy
}

function loadAsV2(parsed: unknown, source: string): Info {
  if (isRecord(parsed)) {
    const known = new Set(Object.keys(ConfigV2.Info.fields))
    const extra = Object.keys(parsed).filter((key) => !known.has(key))
    if (extra.length) {
      throw new InvalidError({
        path: source,
        issues: [
          {
            code: "unrecognized_keys",
            keys: extra,
            path: [],
            message: `Unrecognized key${extra.length === 1 ? "" : "s"}: ${extra.join(", ")}`,
          },
        ],
      })
    }
  }
  ConfigParse.schema(ConfigV2.Info, parsed, source)
  return parsed as Info
}

function retireUnknownKeys(doc: unknown): ReadonlyArray<string> {
  if (!isRecord(doc)) return []
  const known = new Set(Object.keys(ConfigV2.Info.fields))
  const retired = Object.keys(doc).filter((key) => !known.has(key))
  for (const key of retired) delete (doc as Record<string, unknown>)[key]
  return retired
}

export type Info = DeepMutable<typeof ConfigV2.Info.Type>

type State = {
  config: Info
  directories: string[]
  deps: Fiber.Fiber<void>[]
}

export interface Interface {
  readonly get: () => Effect.Effect<Info>
  readonly getGlobal: () => Effect.Effect<Info>
  readonly invalidate: () => Effect.Effect<void>
  readonly directories: () => Effect.Effect<string[]>
  readonly waitForDependencies: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Config") {}

export const use = serviceUse(Service)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const npmSvc = yield* Npm.Service

    const agentStore = yield* AgentConfigStore.Service
    const catalogStore = yield* CatalogStore.Service
    const commandStore = yield* CommandConfigStore.Service
    const referenceStore = yield* ReferenceConfigStore.Service
    const settingsStore = yield* SettingsConfigStore.Service
    const provideStores = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(AgentConfigStore.Service, agentStore),
        Effect.provideService(CatalogStore.Service, catalogStore),
        Effect.provideService(CommandConfigStore.Service, commandStore),
        Effect.provideService(ReferenceConfigStore.Service, referenceStore),
        Effect.provideService(SettingsConfigStore.Service, settingsStore),
        Effect.provideService(FSUtil.Service, fs),
      )

    const readConfigFile = (filepath: string) => fs.readFileStringSafe(filepath).pipe(Effect.orDie)

    const loadConfig = Effect.fnUntraced(function* (
      text: string,
      options: { path: string } | { dir: string; source: string },
      env?: Record<string, string>,
    ) {
      const source = "path" in options ? options.path : options.source
      const expanded = yield* Effect.promise(() =>
        ConfigVariable.substitute(
          "path" in options
            ? { text, type: "path", path: options.path, env }
            : { text, type: "virtual", ...options, env },
        ),
      )
      const parsed = normalizeLoadedConfig(ConfigParse.jsonc(expanded, source))
      const data = loadAsV2(parsed, source)
      if (!("path" in options)) return data

      if (!data.$schema) data.$schema = "https://novaclaw.app/config.json"
      return data
    })

    const loadFile = Effect.fnUntraced(function* (filepath: string, env?: Record<string, string>) {
      yield* Log.event("config.file.load", { path: filepath })
      const text = yield* readConfigFile(filepath)
      if (!text) return {} as Info
      return yield* loadConfig(text, { path: filepath }, env)
    })

    const loadStores = Effect.fnUntraced(function* () {
      yield* provideStores(ConfigSeedStartup.seedAll(Global.Path.config, Global.Path.home))
      const doc = yield* provideStores(ConfigStoreWrite.overlay({}))
      const retired = retireUnknownKeys(doc)
      if (retired.length > 0) {
        const stored = yield* settingsStore.all()
        yield* Effect.forEach(
          retired.filter((key) => key in stored),
          (key) => settingsStore.remove(key),
          { discard: true },
        )
        yield* Log.event("config.store.key.retired", { "config.keys": retired })
      }
      return loadAsV2(doc, "sqlite-stores")
    })

    const [cachedGlobal, invalidateGlobal] = yield* Effect.cachedInvalidateWithTTL(
      loadStores().pipe(
        Effect.tapError((error) => Log.event("config.global.load.failed", { "config.cause": Log.fault(error) })),
        Effect.orElseSucceed((): Info => ({})),
      ),
      Duration.infinity,
    )

    const getGlobal = Effect.fn("Config.getGlobal")(function* () {
      return yield* cachedGlobal
    })

    const writableConfigDir = (dir: string, ctx: InstanceContext) => {
      if (containsPath(dir, ctx)) return true
      const instanceDirs = [
        Global.Path.config,
        path.join(Global.Path.home, ".novaclaw"),
        ...(Flag.NOVACLAW_CONFIG_DIR ? [Flag.NOVACLAW_CONFIG_DIR] : []),
      ]
      return instanceDirs.some((root) => {
        try {
          return FSUtil.containsCanonical(root, dir)
        } catch {
          return false
        }
      })
    }

    const ensureGitignore = Effect.fn("Config.ensureGitignore")(function* (dir: string, ctx: InstanceContext) {
      if (!writableConfigDir(dir, ctx)) return
      const gitignore = path.join(dir, ".gitignore")
      const hasIgnore = yield* fs.existsSafe(gitignore)
      if (!hasIgnore) {
        yield* fs
          .writeFileString(
            gitignore,
            ["node_modules", "package.json", "package-lock.json", "bun.lock", ".gitignore"].join("\n"),
          )
          .pipe(
            Effect.catchIf(
              (e) => e.reason._tag === "PermissionDenied",
              () => Effect.void,
            ),
          )
      }
    })

    const loadInstanceState = Effect.fn("Config.loadInstanceState")(
      function* (ctx: InstanceContext) {
        let result: Info = {}

        const merge = (next: Info) => {
          result = mergeConfigConcatArrays(result, next)
        }

        const mergeRuntimeOverlay = (next: Info) => {
          const settings = { ...next }
          delete settings.agents
          delete settings.default_agent
          merge(settings)
        }

        const stored = yield* getGlobal()
        merge(stored)

        result.agents = result.agents || {}

        const directories = yield* ConfigPaths.directories(ctx.directory, ctx.worktree)

        if (Flag.NOVACLAW_CONFIG_DIR) {
          yield* Log.event("config.directory.load", { "config.directory": Flag.NOVACLAW_CONFIG_DIR })
        }

        const deps: Fiber.Fiber<void>[] = []

        for (const dir of directories) {
          yield* ensureGitignore(dir, ctx).pipe(Effect.orDie)

          if (Flag.NOVACLAW_INSTALL_PLUGIN_TYPES && writableConfigDir(dir, ctx)) {
            const dep = yield* npmSvc
              .install(dir, {
                add: [
                  {
                    name: "@novaclaw/plugin",
                    version: InstallationLocal ? undefined : InstallationVersion,
                  },
                ],
              })
              .pipe(
                Effect.exit,
                Effect.tap((exit) =>
                  Exit.isFailure(exit)
                    ? Log.event("config.dependency.install.failed", {
                        "config.directory": dir,
                        "config.cause": Log.fault(exit.cause),
                      })
                    : Effect.void,
                ),
                Effect.asVoid,
                Effect.forkDetach,
              )
            deps.push(dep)
          }

          result.commands = mergeDeep(result.commands ?? {}, yield* Effect.promise(() => ConfigCommand.load(dir)))
          // (No plugin walk here. `{plugin,plugins}/*.{ts,js}` under a config directory is still a
          // supported place to drop your own plugin, but it is LOADED by
          // `core/src/config/plugin/external.ts`, which does its own walk over the same directories.
          // This service used to walk them too, purely so the file URLs could be projected into the
          // now-deleted `plugins` config key — a listing, never a load.)
        }

        if (process.env.NOVACLAW_CONFIG_CONTENT) {
          const source = "NOVACLAW_CONFIG_CONTENT"
          const next = yield* loadConfig(process.env.NOVACLAW_CONFIG_CONTENT, {
            dir: ctx.directory,
            source,
          })
          mergeRuntimeOverlay(next)
          yield* Log.event("config.content.load", {})
        }

        const managedDir = ConfigManaged.managedConfigDir()
        if (existsSync(managedDir)) {
          for (const file of ["novaclaw.json", "novaclaw.jsonc"]) {
            const source = path.join(managedDir, file)
            mergeRuntimeOverlay(yield* loadFile(source))
          }
        }

        const managed = yield* Effect.promise(() => ConfigManaged.readManagedPreferences())
        if (managed) {
          mergeRuntimeOverlay(
            yield* loadConfig(managed.text, {
              dir: path.dirname(managed.source),
              source: managed.source,
            }),
          )
        }


        if (Flag.NOVACLAW_PERMISSION) {
          try {
            const rules = ConfigPermission.ruleset(JSON.parse(Flag.NOVACLAW_PERMISSION))
            if (rules?.length) result.permissions = [...(result.permissions ?? []), ...rules]
          } catch (err) {
            yield* Log.event("config.permission.parse.failed", { "config.cause": Log.fault(err) })
          }
        }

        if (!result.username) {
          try {
            result.username = os.userInfo().username || "user"
          } catch (err) {
            yield* Log.event("config.username.read.failed", { "config.cause": Log.fault(err) })
            result.username = "user"
          }
        }

        return {
          config: result,
          directories,
          deps,
        }
      },
      Effect.provideService(FSUtil.Service, fs),
    )

    const state = yield* InstanceState.makeRematerializable<State>(
      Effect.fn("Config.state")(function* (ctx) {
        return yield* loadInstanceState(ctx).pipe(Effect.orDie)
      }),
    )

    yield* ConfigStoreWrite.registerReload("instance_config", () =>
      Effect.gen(function* () {
        yield* invalidateGlobal
        yield* InstanceState.rematerializeAll(state)
      }),
    )

    const get = Effect.fn("Config.get")(function* () {
      return yield* InstanceState.use(state, (s) => s.config)
    })

    const directories = Effect.fn("Config.directories")(function* () {
      return yield* InstanceState.use(state, (s) => s.directories)
    })

    const waitForDependencies = Effect.fn("Config.waitForDependencies")(function* () {
      yield* InstanceState.useEffect(state, (s) =>
        Effect.forEach(s.deps, Fiber.join, { concurrency: "unbounded" }).pipe(Effect.asVoid),
      )
    })

    const invalidate = Effect.fn("Config.invalidate")(function* () {
      yield* invalidateGlobal
    })

    return Service.of({
      get,
      getGlobal,
      invalidate,
      directories,
      waitForDependencies,
    })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provide(FSUtil.defaultLayer),
  Layer.provide(Npm.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
  Layer.provide(CatalogStore.defaultLayer),
  Layer.provide(CommandConfigStore.defaultLayer),
  Layer.provide(ReferenceConfigStore.defaultLayer),
  Layer.provide(SettingsConfigStore.defaultLayer),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    FSUtil.node,
    Npm.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
  ],
})

export * as Config from "./config"
