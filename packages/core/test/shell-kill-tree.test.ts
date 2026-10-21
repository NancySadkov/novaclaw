import { afterEach, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Shell } from "@novaclaw/core/shell"

const FIXTURE = path.join(import.meta.dir, "fixture/kill-tree-tree.ts")

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

async function until(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const stop = Date.now() + timeoutMs
  while (Date.now() < stop) {
    if (check()) return true
    await sleep(50)
  }
  return check()
}

type Tree = { handle: ChildProcess; parent: number; grandchild: number; dir: string }

const started: Tree[] = []

async function startTree(detached: boolean): Promise<Tree> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kill-tree-"))
  const out = path.join(dir, "pids.json")
  const handle = spawn(process.execPath, [FIXTURE, out], { stdio: "ignore", detached })
  const tree: Tree = { handle, parent: handle.pid ?? -1, grandchild: -1, dir }
  started.push(tree)

  const stop = Date.now() + 10_000
  while (Date.now() < stop) {
    const text = await fs.readFile(out, "utf8").catch(() => "")
    if (text) {
      const pids = JSON.parse(text) as { parent?: number; grandchild?: number | null }
      if (typeof pids.parent === "number" && typeof pids.grandchild === "number") {
        tree.grandchild = pids.grandchild
        expect(pids.parent).toBe(tree.parent)
        break
      }
    }
    await sleep(50)
  }

  expect(tree.parent).toBeGreaterThan(0)
  expect(tree.grandchild).toBeGreaterThan(0)
  expect(alive(tree.parent)).toBe(true)
  expect(alive(tree.grandchild)).toBe(true)
  return tree
}

afterEach(async () => {
  for (const tree of started.splice(0)) {
    await Shell.killTree(tree.handle)
    await Shell.killTree(tree.grandchild)
    await fs.rm(tree.dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe("Shell.killTree", () => {
  test("kills the grandchild too, given a PID (the MCP stdio shape)", async () => {
    const tree = await startTree(false)

    await Shell.killTree(tree.parent)

    expect(await until(() => !alive(tree.parent), 5_000)).toBe(true)
    expect(await until(() => !alive(tree.grandchild), 5_000)).toBe(true)
  })

  test("kills the grandchild too, given a ChildProcess (the detached runner shape)", async () => {
    const tree = await startTree(true)

    await Shell.killTree(tree.handle)

    expect(await until(() => !alive(tree.parent), 5_000)).toBe(true)
    expect(await until(() => !alive(tree.grandchild), 5_000)).toBe(true)
  })

  test("root-only kill leaves the grandchild alive — the leak killTree exists to close", async () => {
    const tree = await startTree(false)

    tree.handle.kill()

    expect(await until(() => !alive(tree.parent), 5_000)).toBe(true)
    await sleep(500)
    expect(alive(tree.grandchild)).toBe(true)

    await Shell.killTree(tree.grandchild)
    expect(await until(() => !alive(tree.grandchild), 5_000)).toBe(true)
  })

  test("does nothing when there is no pid to kill", async () => {
    await Shell.killTree(undefined)
    await Shell.killTree(null)
    await Shell.killTree(0)
    await Shell.killTree(-1)
    await Shell.killTree({ pid: undefined } as unknown as ChildProcess)
    expect(alive(process.pid)).toBe(true)
  })

  test("honours the exited() short-circuit so a reused pid is never signalled", async () => {
    const tree = await startTree(false)

    await Shell.killTree(tree.parent, { exited: () => true })
    await sleep(300)

    expect(alive(tree.parent)).toBe(true)
    expect(alive(tree.grandchild)).toBe(true)
  })
})

describe("Shell.killTreeSync", () => {
  test("kills the grandchild too (the process.on('exit') shape)", async () => {
    const tree = await startTree(false)

    Shell.killTreeSync(tree.parent)

    expect(await until(() => !alive(tree.parent), 5_000)).toBe(true)
    expect(await until(() => !alive(tree.grandchild), 5_000)).toBe(true)
  })

  test("does nothing when there is no pid to kill", async () => {
    Shell.killTreeSync(undefined)
    Shell.killTreeSync(null)
    Shell.killTreeSync(0)
    Shell.killTreeSync(-1)
    expect(alive(process.pid)).toBe(true)
  })

  test("honours the exited() short-circuit so a reused pid is never signalled", async () => {
    const tree = await startTree(false)

    Shell.killTreeSync(tree.parent, { exited: () => true })
    await sleep(300)

    expect(alive(tree.parent)).toBe(true)
    expect(alive(tree.grandchild)).toBe(true)
  })
})

describe("Shell.descendantsOf", () => {
  const map = (pairs: [number, number][]) => new Map<number, number>(pairs)

  test("returns every descendant, deepest first", () => {
    const parents = map([
      [20, 10],
      [30, 20],
      [21, 10],
      [99, 1],
    ])
    const result = Shell.descendantsOf(10, parents)
    expect([...result].sort((a, b) => a - b)).toEqual([20, 21, 30])
    expect(result.indexOf(30)).toBeLessThan(result.indexOf(20))
    expect(result).not.toContain(99)
  })

  test("never includes the root, and returns nothing for a leaf", () => {
    expect(Shell.descendantsOf(10, map([[10, 1]]))).toEqual([])
    expect(Shell.descendantsOf(10, map([]))).toEqual([])
  })

  test("terminates on a cyclic snapshot", () => {
    const result = Shell.descendantsOf(
      10,
      map([
        [20, 10],
        [10, 20],
        [30, 20],
      ]),
    )
    expect([...result].sort((a, b) => a - b)).toEqual([20, 30])
  })
})

describe("Shell.descendants", () => {
  test("finds a real child through the platform process snapshot", async () => {
    const tree = await startTree(false)
    const descendants = await Shell.descendants(tree.parent)
    expect(descendants).toBeDefined()
    expect(descendants).toContain(tree.grandchild)
  })

  test("returns an empty list for a live leaf instead of confusing it with probe failure", async () => {
    const descendants = await Shell.descendants(process.pid)
    expect(descendants).toBeDefined()
    const tree = await startTree(false)
    expect(await Shell.descendants(tree.grandchild)).toEqual([])
  })
})
