export * as Watcher from "./watcher"

import { Host } from "@novaclaw/host"
import { makeLocationNode } from "../effect/app-node"
import { Context, Duration, Effect, Fiber, Layer, Schedule, Semaphore } from "effect"
import { FileSystemWatcher } from "@novaclaw/schema/filesystem-watcher"
import path from "path"
import { Config } from "../config"
import { EventV2 } from "../event"
import { Flag } from "../flag/flag"
import { FSUtil } from "../fs-util"
import { Git } from "../git"
import { Location } from "../location"
import { lazy } from "../util/lazy"
import { Glob } from "../util/glob"
import { Ignore } from "./ignore"
import { Protected } from "./protected"
import { Log } from "@novaclaw/schema/log"
import { StallLabel } from "../util/stall-label"

declare const NOVACLAW_LIBC: string | undefined

const POLL_INTERVAL_MS = 100

export const Event = FileSystemWatcher.Event

const watcher = lazy((): WatchBinding | undefined => (Host.available() ? { watch: Host.watch } : undefined))

function getBackend() {
  if (process.platform === "win32") return "windows"
  if (process.platform === "linux") return "inotify"
}

function protecteds(dir: string) {
  return Protected.paths().filter((item) => {
    const relative = path.relative(dir, item)
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  })
}

export const hasNativeBinding = () => !!watcher()

export interface WatchBinding {
  readonly watch: (
    directory: string,
    options: { readonly ignoreDirectories: readonly string[] },
  ) => { readonly poll: () => readonly Host.WatchEvent[]; readonly close: () => void }
}

let bindingOverride: WatchBinding | undefined

export function setBindingForTest(binding: WatchBinding | undefined) {
  bindingOverride = binding
}

const binding = () => bindingOverride ?? watcher()

const instances = new Set<Effect.Effect<void>>()

let created = 0
let live = 0

export const reload = () =>
  Effect.forEach([...instances], (refresh) => refresh, { discard: true, concurrency: "unbounded" })

export function liveSubscriptions(): number {
  return live
}

export function subscriptionsCreated(): number {
  return created
}

export function registeredWatchers(): number {
  return instances.size
}

export interface Interface {}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/FileWatcher") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    if (yield* Flag.NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER) return Service.of({})

    const backend = getBackend()
    const location = yield* Location.Service
    if (!backend) {
      yield* Log.event("filesystem.watcher.start.unsupported", {
        directory: location.directory,
        platform: process.platform,
      })
      return Service.of({})
    }

    const w = binding()
    if (!w) {
      yield* Log.event("filesystem.watcher.start.unavailable", {
        directory: location.directory,
        platform: process.platform,
      })
      return Service.of({})
    }

    yield* Log.event("filesystem.watcher.start", {
      directory: location.directory,
      platform: process.platform,
      backend,
    })
    const events = yield* EventV2.Service
    const fs = yield* FSUtil.Service
    const git = yield* Git.Service
    const config = yield* Config.Service
    const rootEnabled = yield* Flag.NOVACLAW_EXPERIMENTAL_FILEWATCHER
    const context = yield* Effect.context()
    const runFork = Effect.runForkWith(context)


    type Subscription = {
      readonly handle: ReturnType<WatchBinding["watch"]>
      readonly fiber: Fiber.Fiber<unknown, unknown>
    }

    const active = new Map<
      string,
      { readonly ignore: readonly string[]; readonly subscription: Subscription }
    >()
    const same = (a: readonly string[] | undefined, b: readonly string[]) =>
      a !== undefined && a.length === b.length && a.every((item, index) => item === b[index])

    const blocked = (patterns: readonly string[], file: string) => {
      if (patterns.length === 0) return false
      const candidate = file.replaceAll("\\", "/")
      for (const pattern of patterns) {
        const normalised = pattern.replaceAll("\\", "/")
        if (candidate === normalised || candidate.startsWith(`${normalised}/`)) return true
        if (Glob.match(normalised, candidate)) return true
      }
      return false
    }

    const subscribe = (directory: string, ignore: string[]) =>
      Effect.suspend(() => {
        const directories = ignore.filter((entry) => !entry.includes("*") && !entry.includes("/") && !entry.includes("\\"))
        const rest = ignore.filter((entry) => !directories.includes(entry))
        let handle: ReturnType<WatchBinding["watch"]>
        try {
          handle = w.watch(directory, { ignoreDirectories: directories })
        } catch (cause) {
          return Log.event("filesystem.watcher.subscribe.failed", {
            directory,
            "filesystem.cause": Log.fault(cause),
          }).pipe(Effect.as(undefined))
        }
        const fiber = runFork(
          Effect.sync(() => {
            for (const event of StallLabel.within("host watch poll", () => handle.poll())) {
              if (event.type === "overflow") {
                runFork(Log.event("filesystem.watcher.overflow", { directory }))
                continue
              }
              if (blocked(rest, event.path)) continue
              if (event.type === "create") runFork(events.publish(Event.Updated, { file: event.path, event: "add" }))
              if (event.type === "update") runFork(events.publish(Event.Updated, { file: event.path, event: "change" }))
              if (event.type === "delete") runFork(events.publish(Event.Updated, { file: event.path, event: "unlink" }))
            }
          }).pipe(Effect.repeat(Schedule.spaced(Duration.millis(POLL_INTERVAL_MS)))),
        )
        return Effect.succeed({ handle, fiber })
      })

    const release = (directory: string, subscription: Subscription) =>
      Effect.suspend(() => {
        live--
        return Fiber.interrupt(subscription.fiber).pipe(
          Effect.andThen(
            Effect.try({ try: () => subscription.handle.close(), catch: (cause) => cause }).pipe(
              Effect.catchCause((cause) =>
                Log.event("filesystem.watcher.release.failed", { directory, "filesystem.cause": Log.fault(cause) }),
              ),
            ),
          ),
        )
      })

    let vcsPlan: { readonly resolved: string | undefined; readonly directory: string } | null | undefined
    const vcsDirectory = Effect.fnUntraced(function* () {
      if (vcsPlan !== undefined) return vcsPlan
      if (location.vcs?.type !== "git") return (vcsPlan = null)
      const resolved = (yield* git.repo.discover(location.directory))?.gitDirectory
      const directory = resolved
        ? yield* fs.realPath(resolved).pipe(Effect.catch(() => Effect.succeed(resolved)))
        : undefined
      vcsPlan = directory ? { resolved, directory } : null
      return vcsPlan
    })

    let vcsIgnore: string[] | undefined
    const vcsIgnoreList = Effect.fnUntraced(function* (directory: string) {
      if (vcsIgnore !== undefined) return vcsIgnore
      const entries = yield* fs.readDirectoryEntries(directory).pipe(Effect.catch(() => Effect.succeed([])))
      return (vcsIgnore = entries.flatMap((entry) => (entry.name === "HEAD" ? [] : [entry.name])))
    })

    const desired = Effect.fnUntraced(function* () {
      const ignore = (yield* config.entries())
        .filter((entry): entry is Config.Document => entry.type === "document")
        .flatMap((item) => item.info.watcher?.ignore ?? [])
      const plan: { readonly directory: string; readonly ignore: string[] }[] = []
      if (rootEnabled)
        plan.push({
          directory: location.directory,
          ignore: [...Ignore.PATTERNS, ...ignore, ...protecteds(location.directory)],
        })
      const vcs = yield* vcsDirectory()
      if (
        vcs &&
        !ignore.includes(".git") &&
        !ignore.includes(vcs.directory) &&
        (vcs.resolved === undefined || !ignore.includes(vcs.resolved))
      )
        plan.push({ directory: vcs.directory, ignore: yield* vcsIgnoreList(vcs.directory) })
      return plan
    })

    const bookkeep = Effect.fnUntraced(function* (
      established: readonly {
        readonly item: { readonly directory: string; readonly ignore: string[] }
        readonly subscription: Subscription | undefined
      }[],
      wanted: ReadonlyMap<string, unknown>,
    ) {
      for (const { item, subscription } of established) {
        const directory = item.directory
        const current = active.get(directory)
        if (!subscription) {
          yield* Log.event("filesystem.watcher.resubscribe.stale", {
            directory,
            "filesystem.ignore.attempted": item.ignore,
            "filesystem.watched": current !== undefined,
            "filesystem.ignore.active": current?.ignore ?? [],
          })
          continue
        }
        if (current) yield* release(directory, current.subscription)
        active.set(directory, { ignore: item.ignore, subscription })
        created++
        live++
      }

      for (const [directory, current] of [...active]) {
        if (wanted.has(directory)) continue
        active.delete(directory)
        yield* release(directory, current.subscription)
      }
    })

    const reconcile = Effect.fnUntraced(function* () {
      const plan = yield* desired()
      const wanted = new Map(plan.map((item) => [item.directory, item] as const))

      const stale = [...wanted.values()].filter((item) => !same(active.get(item.directory)?.ignore, item.ignore))
      const established = yield* Effect.forEach(
        stale,
        (item) => subscribe(item.directory, item.ignore).pipe(Effect.map((subscription) => ({ item, subscription }))),
        { concurrency: "unbounded" },
      )

      yield* Effect.uninterruptible(bookkeep(established, wanted))
    })

    const gate = Semaphore.makeUnsafe(1)
    let disposed = false
    const refresh = gate.withPermit(Effect.suspend(() => (disposed ? Effect.void : reconcile()))).pipe(
      Effect.catchCause((cause) =>
        Log.event("filesystem.watcher.resubscribe.failed", {
          directory: location.directory,
          "filesystem.cause": Log.fault(cause),
        }),
      ),
    )

    yield* Effect.addFinalizer(() => {
      instances.delete(refresh)
      return gate.withPermit(
        Effect.suspend(() => {
          disposed = true
          const entries = [...active]
          active.clear()
          return Effect.forEach(entries, ([directory, entry]) => release(directory, entry.subscription), {
            discard: true,
          })
        }),
      )
    })

    yield* Effect.forkScoped(refresh)
    instances.add(refresh)

    return Service.of({})
  }).pipe(
    Effect.catchCause((cause) => {
      return Log.event("filesystem.watcher.init.failed", { "filesystem.cause": Log.fault(cause) }).pipe(
        Effect.as(Service.of({})),
      )
    }),
  ),
)

export const locationLayer = layer.pipe(Layer.provide(Config.locationLayer), Layer.provide(Git.defaultLayer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FSUtil.node, Location.node, Config.node, Git.node, EventV2.node],
})
