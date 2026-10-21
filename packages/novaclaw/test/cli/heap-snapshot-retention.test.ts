import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Heap } from "../../src/cli/heap"
import { tmpdir } from "../fixture/fixture"


const plant = (home: string, names: readonly string[]) => {
  fs.mkdirSync(home, { recursive: true })
  const base = Date.now() - names.length * 60_000
  return names.map((name, index) => {
    const file = path.join(home, `${name}.heapsnapshot`)
    fs.writeFileSync(file, Buffer.alloc(16, 0x61))
    const at = new Date(base + index * 60_000)
    fs.utimesSync(file, at, at)
    return file
  })
}

const names = (home: string) => fs.readdirSync(home).sort()

describe("the diagnostics directory bounds itself", () => {
  test("🔴 only the newest snapshots survive, oldest deleted first", async () => {
    await using dir = await tmpdir()
    const home = path.join(dir.path, "diagnostics")
    const planted = plant(home, ["heap-1-a", "heap-2-b", "heap-3-c", "heap-4-d"])

    Heap.prune(home, 2)

    expect(names(home)).toEqual(["heap-3-c.heapsnapshot", "heap-4-d.heapsnapshot"])
    expect(planted.slice(0, 2).map((file) => fs.existsSync(file))).toEqual([false, false])
  })

  test("CONTROL: a directory already inside the bound loses nothing, and non-snapshots are not ours", async () => {
    await using dir = await tmpdir()
    const home = path.join(dir.path, "diagnostics")
    plant(home, ["heap-1-a", "heap-2-b"])
    fs.writeFileSync(path.join(home, "notes.txt"), "an operator left this here")

    Heap.prune(home, 2)

    expect(names(home)).toEqual(["heap-1-a.heapsnapshot", "heap-2-b.heapsnapshot", "notes.txt"])
  })

  test("a directory that does not exist yet is not an error — the first snapshot creates it", async () => {
    await using dir = await tmpdir()
    expect(() => Heap.prune(path.join(dir.path, "never-made"), 2)).not.toThrow()
  })
})

describe("the bound is WIRED, not merely available", () => {
  test("🔴 the snapshot writer prunes before it writes", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "..", "src", "cli", "heap.ts"), "utf8")
    expect(source).toContain("prune(home,")
    expect(source.indexOf("prune(home,")).toBeLessThan(source.indexOf("writeHeapSnapshot(file)"))
  })
})
