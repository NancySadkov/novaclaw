import { describe, expect } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Cause, Effect, Exit } from "effect"
import { Worktree } from "../../src/worktree"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Worktree.node, FSUtil.node])))

const exists = (target: string) =>
  Effect.promise(() =>
    fs
      .stat(target)
      .then(() => true)
      .catch(() => false),
  )

const outsideTree = (label: string) =>
  Effect.gen(function* () {
    const dir = path.join(os.tmpdir(), `novaclaw-worktree-outside-${label}-${Math.random().toString(36).slice(2)}`)
    yield* Effect.promise(() => fs.mkdir(path.join(dir, "keep"), { recursive: true }))
    yield* Effect.promise(() => fs.writeFile(path.join(dir, "keep", "precious.txt"), "not ours to delete"))
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => fs.rm(dir, { recursive: true, force: true })).pipe(Effect.ignore),
    )
    return dir
  })

const containerRoot = Effect.gen(function* () {
  const svc = yield* Worktree.Service
  const probe = yield* svc.makeWorktreeInfo({ name: "probe" })
  return path.dirname(probe.directory)
})

const expectRefusal = (exit: Exit.Exit<boolean, unknown>, directory: string) => {
  expect(Exit.isFailure(exit)).toBe(true)
  if (!Exit.isFailure(exit)) return
  const error = Cause.squash(exit.cause)
  expect(error).toBeInstanceOf(Worktree.OutsideRootError)
  if (error instanceof Worktree.OutsideRootError) {
    expect(error._tag).toBe("WorktreeOutsideRootError")
    expect(error.directory).toBe(directory)
  }
}

describe("Worktree.remove containment", () => {
  it.instance(
    "🔴 refuses a directory outside the instance's worktree root, and deletes nothing",
    () =>
      Effect.gen(function* () {
        const svc = yield* Worktree.Service
        const outside = yield* outsideTree("plain")
        const victim = path.join(outside, "keep")

        const exit = yield* Effect.exit(svc.remove({ directory: victim }))

        expectRefusal(exit, victim)
        expect(yield* exists(path.join(victim, "precious.txt"))).toBe(true)
      }),
    { git: true },
  )

  it.instance(
    "🔴 refuses a `..` traversal that leaves the worktree root",
    () =>
      Effect.gen(function* () {
        const svc = yield* Worktree.Service
        const root = yield* containerRoot
        const outside = yield* outsideTree("traversal")

        const traversal = `${root}${path.sep}${path.relative(root, outside)}`
        expect(traversal).toContain("..")
        expect(path.resolve(traversal)).toBe(path.resolve(outside))

        const exit = yield* Effect.exit(svc.remove({ directory: traversal }))

        expectRefusal(exit, traversal)
        expect(yield* exists(path.join(outside, "keep", "precious.txt"))).toBe(true)
      }),
    { git: true },
  )

  it.instance(
    "🔴 refuses a link inside the worktree root that points out of it",
    () =>
      Effect.gen(function* () {
        const svc = yield* Worktree.Service
        const root = yield* containerRoot
        const outside = yield* outsideTree("link")
        const link = path.join(root, `escape-${Math.random().toString(36).slice(2)}`)

        const linked = yield* Effect.tryPromise(() =>
          fs.symlink(outside, link, process.platform === "win32" ? "junction" : "dir"),
        ).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => fs.rm(link, { recursive: true, force: true })).pipe(Effect.ignore),
        )
        if (!linked) {
          console.warn("worktree containment: could not create a link on this machine — link arm NOT exercised")
          return
        }

        const exit = yield* Effect.exit(svc.remove({ directory: link }))

        expectRefusal(exit, link)
        expect(yield* exists(path.join(outside, "keep", "precious.txt"))).toBe(true)
      }),
    { git: true },
  )

  it.instance(
    "still cleans an orphaned worktree directory INSIDE the worktree root",
    () =>
      Effect.gen(function* () {
        const svc = yield* Worktree.Service
        const info = yield* svc.makeWorktreeInfo({ name: "orphan" })
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => fs.rm(info.directory, { recursive: true, force: true })).pipe(Effect.ignore),
        )
        yield* Effect.promise(() => fs.mkdir(path.join(info.directory, "sub"), { recursive: true }))
        yield* Effect.promise(() => fs.writeFile(path.join(info.directory, "sub", "leftover.txt"), "x"))

        expect(yield* svc.remove({ directory: info.directory })).toBe(true)
        expect(yield* exists(info.directory)).toBe(false)
      }),
    { git: true },
  )
})
