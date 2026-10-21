import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import { homedir } from "os"
import path from "path"
import { Effect } from "effect"
import { FSUtil } from "@novaclaw/core/fs-util"
import { tmpdir } from "./fixture/tmpdir"

describe("FSUtil.walkBoundary — a walk boundary is never a whole volume", () => {
  test("🔴 the no-repository sentinel and a volume root both stop at the home floor", () => {
    const start = path.join(homedir(), "novaclaw-walk-fixture", "deep")

    for (const sentinel of ["/", path.parse(path.resolve(start)).root]) {
      const boundary = FSUtil.walkBoundary(start, sentinel)

      expect(FSUtil.isVolumeRoot(boundary), `boundary for ${JSON.stringify(sentinel)} is a volume root`).toBe(false)
      expect(FSUtil.contains(boundary, start)).toBe(true)
      expect(path.relative(boundary, homedir())).toBe("")
    }
  })

  test("a start folder outside home is bounded by ITSELF, never by nothing", () => {
    const outside = path.join(path.parse(homedir()).root, "novaclaw-not-a-real-directory", "deep")
    expect(FSUtil.contains(homedir(), outside)).toBe(false)

    expect(path.relative(FSUtil.walkBoundary(outside, "/"), outside)).toBe("")
  })

  test("a real ancestor boundary is honoured unchanged — this is not a wall", () => {
    const root = path.join(homedir(), "novaclaw-walk-fixture")
    const start = path.join(root, "a", "b")
    expect(path.relative(FSUtil.walkBoundary(start, root), root)).toBe("")
  })

  test("a boundary that is not an ancestor of the start folder is clamped to the start folder", () => {
    const start = path.join(homedir(), "novaclaw-walk-fixture", "a", "b")
    const elsewhere = path.join(homedir(), "novaclaw-walk-fixture-other")
    expect(path.relative(FSUtil.walkBoundary(start, elsewhere), start)).toBe("")
  })
})

const up = (options: { targets: string[]; start: string; stop?: string }) =>
  Effect.runPromise(FSUtil.use.up(options).pipe(Effect.provide(FSUtil.defaultLayer)))

describe("FSUtil.up — the boundary is enforced by the primitive, not remembered by the caller", () => {
  test("🔴 a stop that is not an ancestor of the start folder does not license the ancestors", async () => {
    await using tmp = await tmpdir()
    const project = path.join(tmp.path, "project")
    const deep = path.join(project, "packages", "app")
    const elsewhere = path.join(tmp.path, "elsewhere")
    await fs.mkdir(path.join(project, ".novaclaw"), { recursive: true })
    await fs.mkdir(path.join(deep, ".novaclaw"), { recursive: true })
    await fs.mkdir(elsewhere, { recursive: true })

    expect(await up({ targets: [".novaclaw"], start: deep, stop: elsewhere })).toEqual([
      path.join(deep, ".novaclaw"),
    ])

    expect(await up({ targets: [".novaclaw"], start: deep, stop: project })).toEqual([
      path.join(deep, ".novaclaw"),
      path.join(project, ".novaclaw"),
    ])
  })

  test("an omitted stop is still unbounded — repository discovery walks past home by design", async () => {
    await using tmp = await tmpdir()
    const project = path.join(tmp.path, "project")
    const deep = path.join(project, "packages", "app")
    await fs.mkdir(path.join(project, ".novaclaw"), { recursive: true })
    await fs.mkdir(deep, { recursive: true })

    expect(await up({ targets: [".novaclaw"], start: deep })).toContainEqual(path.join(project, ".novaclaw"))
  })
})
