import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CrossSpawnSpawner } from "@novaclaw/core/cross-spawn-spawner"
import { Global } from "@novaclaw/core/global"
import { Repository } from "@novaclaw/core/repository"
import { RepositoryCache } from "@novaclaw/core/repository-cache"
import { git, withRemote } from "./fixture/git"
import { testEffect } from "./lib/effect"

const it = testEffect(Layer.empty)

const BUDGET_MS = 60_000

const GIT_SPAWNS = {
  stale: 5,
  concurrent: 11,
  originMismatch: 12,
  failures: 1,
} as const

describe("RepositoryCache", () => {
  it.live(
    "replaces a stale cache directory before cloning",
    () =>
      withRemote((fixture) => {
        const spawns: string[] = []
        return Effect.gen(function* () {
          const localPath = Repository.cachePath(path.join(fixture.root, "repos"), fixture.reference)
          yield* Effect.promise(async () => {
            await fs.mkdir(localPath, { recursive: true })
            await fs.writeFile(path.join(localPath, "stale.txt"), "stale")
          })

          const result = yield* (yield* RepositoryCache.Service).ensure({ reference: fixture.reference })

          expect(result.status).toBe("cloned")
          expect(yield* exists(path.join(localPath, "stale.txt"))).toBe(false)
          expect(yield* read(path.join(localPath, "README.md"))).toBe("one\n")
          expectSpawns(spawns, GIT_SPAWNS.stale)
        }).pipe(Effect.provide(cacheLayer(fixture.root, spawns)))
      }),
    BUDGET_MS,
  )

  it.live(
    "serializes concurrent materialization for the same checkout",
    () =>
      withRemote((fixture) => {
        const spawns: string[] = []
        return Effect.gen(function* () {
          const cache = yield* RepositoryCache.Service
          const results = yield* Effect.all(
            [cache.ensure({ reference: fixture.reference }), cache.ensure({ reference: fixture.reference })],
            { concurrency: "unbounded" },
          )

          expect(results.map((result) => result.status).toSorted()).toEqual(["cached", "cloned"])
          expect(results[0].localPath).toBe(results[1].localPath)
          expect(spawns.filter((command) => command.startsWith("clone "))).toHaveLength(1)
          expectSpawns(spawns, GIT_SPAWNS.concurrent)
        }).pipe(Effect.provide(cacheLayer(fixture.root, spawns)))
      }),
    BUDGET_MS,
  )

  it.live(
    "replaces an existing checkout whose origin does not match",
    () =>
      withRemote((fixture) => {
        const spawns: string[] = []
        return Effect.gen(function* () {
          const cache = yield* RepositoryCache.Service
          const initial = yield* cache.ensure({ reference: fixture.reference })
          yield* Effect.promise(async () => {
            await git(initial.localPath, "config", "remote.origin.url", "https://git.example.test/other/repo.git")
            await fs.writeFile(path.join(initial.localPath, "stale.txt"), "stale")
          })

          const replaced = yield* cache.ensure({ reference: fixture.reference })

          expect(replaced.status).toBe("cloned")
          expect(yield* exists(path.join(replaced.localPath, "stale.txt"))).toBe(false)
          expectSpawns(spawns, GIT_SPAWNS.originMismatch)
        }).pipe(Effect.provide(cacheLayer(fixture.root, spawns)))
      }),
    BUDGET_MS,
  )

  it.live("returns typed validation and clone failures", () =>
    withRemote((fixture) => {
      const spawns: string[] = []
      return Effect.gen(function* () {
        const cache = yield* RepositoryCache.Service
        const invalidRepository = yield* Effect.flip(RepositoryCache.parseRemote("not-a-repo"))
        expect(invalidRepository).toBeInstanceOf(RepositoryCache.InvalidRepositoryError)

        const invalidBranch = yield* Effect.flip(cache.ensure({ reference: fixture.reference, branch: "../unsafe" }))
        expect(invalidBranch).toBeInstanceOf(RepositoryCache.InvalidBranchError)

        const cloneFailure = yield* Effect.flip(
          cache.ensure({
            reference: { ...fixture.reference, remote: pathToFileURL(path.join(fixture.root, "missing.git")).href },
          }),
        )
        expect(cloneFailure).toBeInstanceOf(RepositoryCache.CloneFailedError)
        expectSpawns(spawns, GIT_SPAWNS.failures)
      }).pipe(Effect.provide(cacheLayer(fixture.root, spawns)))
    }),
  )
})

function expectSpawns(spawns: readonly string[], ceiling: number) {
  if (spawns.length > ceiling)
    throw new Error(
      `RepositoryCache spawned ${spawns.length} child processes, above the shrink-only pin of ${ceiling}.\n` +
        `This pin is what detects a cost regression here, because the wall clock no longer can (see\n` +
        `BUDGET_MS above). Raise it only with the reason, never to make a red go away:\n` +
        spawns.map((command) => `  git ${command}`).join("\n"),
    )
  expect(spawns.length).toBeLessThanOrEqual(ceiling)
}

function cacheLayer(root: string, spawns: string[]) {
  return AppNodeBuilder.build(RepositoryCache.node, [
    [Global.node, Global.layerWith({ state: path.join(root, "state"), repos: path.join(root, "repos") })],
    [CrossSpawnSpawner.node, recordingSpawner(spawns)],
  ])
}

function recordingSpawner(into: string[]) {
  return Layer.effect(
    ChildProcessSpawner,
    Effect.gen(function* () {
      const inner = yield* ChildProcessSpawner
      return {
        ...inner,
        spawn: (command: ChildProcess.Command) => {
          into.push(describeCommand(command))
          return inner.spawn(command)
        },
      }
    }),
  ).pipe(Layer.provide(CrossSpawnSpawner.defaultLayer))
}

function describeCommand(command: ChildProcess.Command): string {
  return command._tag === "StandardCommand"
    ? command.args.join(" ")
    : `${describeCommand(command.left)} | ${describeCommand(command.right)}`
}

function read(file: string) {
  return Effect.promise(() => fs.readFile(file, "utf8")).pipe(Effect.map((content) => content.replace(/\r\n/g, "\n")))
}

function exists(file: string) {
  return Effect.promise(() =>
    fs.stat(file).then(
      () => true,
      () => false,
    ),
  )
}
