import { $ } from "bun"
import { execFile } from "child_process"
import * as fs from "fs/promises"
import fsSync from "fs"
import os from "os"
import path from "path"
import { promisify } from "util"

import { Effect, Context, Layer, Schema, Scope } from "effect"
import { sql } from "drizzle-orm"
import type * as PlatformError from "effect/PlatformError"
import { CrossSpawnSpawner } from "@novaclaw/core/cross-spawn-spawner"
import type { ChildProcessSpawner } from "effect/unstable/process"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogSeed } from "@novaclaw/core/catalog-seed"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { SettingsConfigSeed } from "@novaclaw/core/settings-config-seed"
import { ProviderV2 } from "@novaclaw/core/provider"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { memoMap } from "@novaclaw/core/effect/memo-map"
import { Config } from "@/config/config"
import { InstanceRef } from "../../src/effect/instance-ref"
import { InstanceBootstrap } from "../../src/project/bootstrap-service"
import type { InstanceContext } from "../../src/project/instance-context"
import { InstanceRuntime } from "../../src/project/instance-runtime"
import { InstanceStore } from "../../src/project/instance-store"
import { TestLLMServer } from "../lib/llm-server"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
export const testInstanceStoreLayer = InstanceStore.defaultLayer.pipe(Layer.provide(noopBootstrap))

export async function provideTestInstance<R>(input: {
  directory: string
  init?: Effect.Effect<void>
  fn: (ctx: InstanceContext) => R
}) {
  const ctx = await InstanceRuntime.load({ directory: input.directory })
  try {
    if (input.init) await Effect.runPromise(input.init.pipe(Effect.provideService(InstanceRef, ctx)))
    return await input.fn(ctx)
  } finally {
    await InstanceRuntime.disposeInstance(ctx)
  }
}

export async function withTestInstance<R>(input: { directory: string; fn: (ctx: InstanceContext) => R }) {
  return input.fn(await InstanceRuntime.load({ directory: input.directory }))
}

export async function reloadTestInstance(input: { directory: string }) {
  return InstanceRuntime.reloadInstance(input)
}

export async function disposeAllInstances() {
  await InstanceRuntime.disposeAllInstances()
}

function sanitizePath(p: string): string {
  return p.replace(/\0/g, "")
}

function exists(dir: string) {
  return fs
    .stat(dir)
    .then(() => true)
    .catch(() => false)
}

function clean(dir: string) {
  return fs.rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })
}


const execFileAsync = promisify(execFile)

const gitExec = async (cwd: string, ...args: string[]) => {
  await execFileAsync("git", args, { cwd })
}

const TEMPLATE_PREFIX = "novaclaw-test-git-template-"
let templateHome: string | undefined
let gitTemplate: Promise<string> | undefined

function templateRoot(): string {
  if (templateHome !== undefined) return templateHome
  reapAbandonedTemplateRoots()
  const root = path.join(os.tmpdir(), `${TEMPLATE_PREFIX}${process.pid}`)
  fsSync.rmSync(root, { recursive: true, force: true })
  fsSync.mkdirSync(root, { recursive: true })
  templateHome = root
  process.on("exit", () => {
    try {
      fsSync.rmSync(root, { recursive: true, force: true })
    } catch {
      // A teardown failure must never turn a green suite red — the reap above is the real mechanism.
    }
  })
  return root
}

function reapAbandonedTemplateRoots() {
  let entries: string[]
  try {
    entries = fsSync.readdirSync(os.tmpdir())
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(TEMPLATE_PREFIX)) continue
    const pid = Number(entry.slice(TEMPLATE_PREFIX.length))
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      process.kill(pid, 0)
      continue
    } catch (error) {
      if ((error as { code?: string } | undefined)?.code === "EPERM") continue
    }
    try {
      fsSync.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true })
    } catch {
      // Another process may be reaping the same root; losing the race is fine.
    }
  }
}

export function gitTemplateDir() {
  gitTemplate ??= (async () => {
    const directory = path.join(templateRoot(), "repo")
    await fs.mkdir(directory, { recursive: true })
    await gitExec(directory, "init")
    await gitExec(directory, "config", "core.fsmonitor", "false")
    await gitExec(directory, "config", "commit.gpgsign", "false")
    await gitExec(directory, "config", "maintenance.auto", "false")
    await gitExec(directory, "config", "gc.auto", "0")
    await gitExec(directory, "config", "user.email", "test@novaclaw.test")
    await gitExec(directory, "config", "user.name", "Test")
    return directory
  })()
  return gitTemplate
}

async function provisionGit(dir: string) {
  await fs.cp(await gitTemplateDir(), dir, { recursive: true, preserveTimestamps: true })
  await gitExec(dir, "commit", "--allow-empty", "-m", `root commit ${dir}`)
}

let fsmonitorEnabledGlobally: Promise<boolean> | undefined
function fsmonitorCouldRun() {
  fsmonitorEnabledGlobally ??= execFileAsync("git", ["config", "--get", "core.fsmonitor"], { cwd: os.tmpdir() })
    .then(({ stdout }) => stdout.trim() !== "" && stdout.trim() !== "false")
    .catch(() => false)
  return fsmonitorEnabledGlobally
}

async function stop(dir: string) {
  if (!(await fsmonitorCouldRun())) return
  if (!(await exists(dir))) return
  await $`git fsmonitor--daemon stop`.cwd(dir).quiet().nothrow()
}

const configStores = LayerNode.compile(
  LayerNode.group([
    Database.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
    Config.node,
  ]),
)

const applyConfig = (config: Partial<Config.Info>) =>
  ConfigStoreWrite.apply(Schema.decodeUnknownSync(ConfigV2.Info)(config)).pipe(Effect.orDie)

const applyConfigScoped = (config: Partial<Config.Info>) =>
  Effect.gen(function* () {
    yield* applyConfig(config).pipe(Effect.provide(configStores))
    yield* Effect.acquireRelease(
      Effect.promise(() => provisionConfig(config)),
      () => Effect.promise(() => releaseConfig().catch(() => undefined)),
    )
  })

const serverStores = LayerNode.compile(
  LayerNode.group([
    Database.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
    Config.node,
  ]),
)

type ServerServices = Layer.Success<typeof serverStores>
let serverServices: Promise<Context.Context<ServerServices>> | undefined

function onServer<A, E>(effect: Effect.Effect<A, E, ServerServices>) {
  serverServices ??= Effect.runPromise(Layer.buildWithMemoMap(serverStores, memoMap, Scope.makeUnsafe()))
  return serverServices.then((context) => Effect.runPromise(effect.pipe(Effect.provide(context))))
}

type Routed = {
  settings: string[]
  references: string[]
  providers: string[]
  credentials: string[]
  agents: string[]
  commands: string[]
  defaults: ("model" | "default_agent")[]
}

const provisioned: { [K in keyof Routed]: Set<Routed[K][number]> } = {
  settings: new Set(),
  references: new Set(),
  providers: new Set(),
  credentials: new Set(),
  agents: new Set(),
  commands: new Set(),
  defaults: new Set(),
}

const anythingProvisioned = () => Object.values(provisioned).some((entries) => entries.size > 0)

const isSettingsKey = (key: string) => (SettingsConfigSeed.settingsKeys() as readonly string[]).includes(key)

const REFUSED: Record<string, string> = {}

function expandedProviderIDs(models: Partial<Config.Info>["models"]): string[] {
  if (models === undefined) return []
  return Object.keys(CatalogSeed.groupsFromModels(models as Record<string, unknown>))
}

export function routeConfig(config: Partial<Config.Info>): Routed {
  const routed: Routed = {
    settings: [],
    references: [],
    providers: [],
    credentials: [],
    agents: [],
    commands: [],
    defaults: [],
  }
  for (const key of Object.keys(config)) {
    if (key === "$schema") continue
    if (isSettingsKey(key)) {
      routed.settings.push(key)
      continue
    }
    if (key === "models") routed.providers.push(...expandedProviderIDs(config.models))
    else if (key === "endpoint_credentials")
      routed.credentials.push(...Object.keys(config.endpoint_credentials ?? {}))
    else if (key === "agents") routed.agents.push(...Object.keys(config.agents ?? {}))
    else if (key === "commands") routed.commands.push(...Object.keys(config.commands ?? {}))
    else if (key === "references") routed.references.push(...Object.keys(config.references ?? {}))
    else if (key === "model") routed.defaults.push("model")
    else if (key === "default_agent") routed.defaults.push("default_agent")
    else
      throw new Error(
        `tmpdir({ config }): "${key}" cannot be undone between tests, so this fixture will not write it. ` +
          (REFUSED[key] ??
            `It routes to a store clearProvisioned() does not reach — teach clearProvisioned() to ` +
              `remove it, add its arm to routeConfig(), and add it to the Routed type.`),
      )
  }
  return routed
}

const PRESERVED_TABLES: ReadonlySet<string> = new Set([
  "migration",
  "data_migration",
  "runtime_setting",
  "catalog_provider",
  "catalog_setting",
  "agent_config",
  "agent_setting",
  "command_config",
  "reference_config",
  "instance_identity",
])

const PRESERVED_PREFIXES = ["sqlite_", "kb_chunk_vec"]

const isPreserved = (table: string) =>
  PRESERVED_TABLES.has(table) || PRESERVED_PREFIXES.some((prefix) => table.startsWith(prefix))

export const sweepDataPlane = () =>
  onServer(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const rows = (yield* db
        .all(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
        .pipe(Effect.orDie)) as { name: string }[]

      const cleared: string[] = []
      const skipped: string[] = []
      for (const { name } of rows) {
        if (isPreserved(name)) continue
        const ok = yield* db.run(sql`DELETE FROM ${sql.identifier(name)}`).pipe(
          Effect.as(true),
          Effect.catchCause(() => Effect.succeed(false)),
        )
        ;(ok ? cleared : skipped).push(name)
      }

      yield* clearProvisioned
      yield* Config.use.invalidate()
      return { cleared, skipped }
    }),
  )

const clearProvisioned = Effect.gen(function* () {
  if (provisioned.settings.size > 0) {
    const settings = yield* SettingsConfigStore.Service
    for (const key of provisioned.settings) yield* settings.remove(key)
    provisioned.settings.clear()
  }
  if (provisioned.references.size > 0) {
    const references = yield* ReferenceConfigStore.Service
    for (const name of provisioned.references) yield* references.removeReference(name)
    provisioned.references.clear()
  }
  if (provisioned.providers.size > 0) {
    const catalog = yield* CatalogStore.Service
    for (const id of provisioned.providers) yield* catalog.removeProvider(ProviderV2.ID.make(id))
    provisioned.providers.clear()
  }
  if (provisioned.credentials.size > 0) {
    yield* (yield* CatalogStore.Service).setCredentials({})
    provisioned.credentials.clear()
  }
  if (provisioned.agents.size > 0) {
    const agents = yield* AgentConfigStore.Service
    for (const name of provisioned.agents) yield* agents.removeAgent(name)
    provisioned.agents.clear()
  }
  if (provisioned.commands.size > 0) {
    const commands = yield* CommandConfigStore.Service
    for (const name of provisioned.commands) yield* commands.removeCommand(name)
    provisioned.commands.clear()
  }
  if (provisioned.defaults.size > 0) {
    if (provisioned.defaults.has("model")) yield* (yield* CatalogStore.Service).clearDefault()
    if (provisioned.defaults.has("default_agent")) yield* (yield* AgentConfigStore.Service).clearDefault()
    provisioned.defaults.clear()
  }
})

async function provisionConfig(config: Partial<Config.Info>) {
  const routed = routeConfig(config)
  const write = applyConfig(config)
  await onServer(
    Effect.gen(function* () {
      yield* clearProvisioned
      yield* write
      yield* Config.use.invalidate()
    }),
  )
  for (const [destination, entries] of Object.entries(routed))
    for (const entry of entries) (provisioned[destination as keyof Routed] as Set<string>).add(entry)
}

function releaseConfig() {
  if (!anythingProvisioned()) return Promise.resolve()
  return onServer(
    Effect.gen(function* () {
      yield* clearProvisioned
      yield* Config.use.invalidate()
    }),
  )
}

export const readConfigStores = () =>
  onServer(
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const agents = yield* AgentConfigStore.Service
      const commands = yield* CommandConfigStore.Service
      const references = yield* ReferenceConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      return {
        providers: Object.keys(yield* catalog.providers()),
        model: yield* catalog.getDefault(),
        agents: Object.keys(yield* agents.agents()),
        default_agent: yield* agents.getDefault(),
        commands: Object.keys(yield* commands.commands()),
        references: Object.keys(yield* references.references()),
        settings: Object.keys(yield* settings.all()),
      }
    }),
  )

type TmpDirOptions<T> = {
  git?: boolean
  config?: Partial<Config.Info>
  init?: (dir: string) => Promise<T>
  dispose?: (dir: string) => Promise<T>
}
export async function tmpdir<T>(options?: TmpDirOptions<T>) {
  const dirpath = sanitizePath(path.join(os.tmpdir(), "novaclaw-test-" + Math.random().toString(36).slice(2)))
  await fs.mkdir(dirpath, { recursive: true })
  if (options?.git) {
    await provisionGit(dirpath)
  }
  if (options?.config) await provisionConfig(options.config)
  const realpath = sanitizePath(await fs.realpath(dirpath))
  const extra = await options?.init?.(realpath)
  const result = {
    [Symbol.asyncDispose]: async () => {
      try {
        await options?.dispose?.(realpath)
      } finally {
        if (options?.config) await releaseConfig().catch(() => undefined)
        if (options?.git) await stop(realpath).catch(() => undefined)
        await clean(realpath).catch(() => undefined)
      }
    },
    path: realpath,
    extra: extra as T,
  }
  return result
}

export function tmpdirScoped<E = never, R = never>(options?: {
  git?: boolean
  config?: Partial<Config.Info> | (() => Partial<Config.Info>)
  init?: (directory: string) => Effect.Effect<void, E, R>
}) {
  return Effect.gen(function* () {
    const dirpath = sanitizePath(path.join(os.tmpdir(), "novaclaw-test-" + Math.random().toString(36).slice(2)))
    yield* Effect.promise(() => fs.mkdir(dirpath, { recursive: true }))
    const dir = sanitizePath(yield* Effect.promise(() => fs.realpath(dirpath)))

    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        if (options?.git) await stop(dir).catch(() => undefined)
        await clean(dir).catch(() => undefined)
      }),
    )

    if (options?.git) {
      yield* Effect.promise(() => provisionGit(dir))
    }

    if (options?.config) {
      const resolved = typeof options.config === "function" ? options.config() : options.config
      yield* applyConfigScoped(resolved)
    }

    if (options?.init) yield* options.init(dir)

    return dir
  })
}

export const provideInstance =
  (directory: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | InstanceStore.Service> =>
    InstanceStore.Service.use((store) => store.provide({ directory }, self))

export const provideInstanceEffect =
  (directory: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | InstanceStore.Service> =>
    InstanceStore.Service.use((store) => store.provide({ directory }, self))

export const reloadInstance = (input: InstanceStore.LoadInput) =>
  InstanceStore.Service.use((store) => store.reload(input))

export const disposeAllInstancesEffect = InstanceStore.Service.use((store) => store.disposeAll())

export function provideTmpdirInstance<A, E, R>(
  self: (path: string) => Effect.Effect<A, E, R>,
  options?: { git?: boolean; config?: Partial<Config.Info> | (() => Partial<Config.Info>) },
) {
  return Effect.gen(function* () {
    const path = yield* tmpdirScoped(options)
    return yield* self(path).pipe(provideInstance(path))
  }).pipe(Effect.provide(testInstanceStoreLayer))
}

export class TestInstance extends Context.Service<TestInstance, { readonly directory: string }>()("@test/Instance") {}

export const requireInstance = Effect.gen(function* () {
  const instance = yield* InstanceRef
  if (!instance) return yield* Effect.die(new Error("missing test instance"))
  return instance
})

export const withTmpdirInstance =
  <E2 = never, R2 = never>(options?: {
    git?: boolean
    config?: Partial<Config.Info> | (() => Partial<Config.Info>)
    init?: (directory: string) => Effect.Effect<void, E2, R2>
  }) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped(options)
      return yield* self.pipe(Effect.provideService(TestInstance, { directory }), provideInstanceEffect(directory))
    }).pipe(Effect.provide(testInstanceStoreLayer), Effect.provide(CrossSpawnSpawner.defaultLayer))

export function provideTmpdirServer<A, E, R>(
  self: (input: { dir: string; llm: TestLLMServer["Service"] }) => Effect.Effect<A, E, R>,
  options?: { git?: boolean; config?: (url: string) => Partial<Config.Info> },
): Effect.Effect<
  A,
  E | PlatformError.PlatformError,
  R | TestLLMServer | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    return yield* provideTmpdirInstance((dir) => self({ dir, llm }), {
      git: options?.git,
      config: options?.config?.(llm.url),
    })
  })
}
