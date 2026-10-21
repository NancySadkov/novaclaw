import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { FSUtil } from "@novaclaw/core/fs-util"
import { tmpdir } from "./fixture/tmpdir"

const DIR_LINK = process.platform === "win32" ? "junction" : "dir"

describe("FSUtil.canonical — the boundary is the FILE, not a spelling of it", () => {
  test("🔴 a target under a directory link that leaves the root is seen leaving it", async () => {
    await using tmp = await tmpdir()
    const root = path.join(tmp.path, "project")
    const outside = path.join(tmp.path, "outside")
    await fs.mkdir(root, { recursive: true })
    await fs.mkdir(outside, { recursive: true })
    await fs.symlink(outside, path.join(root, "escape"), DIR_LINK)

    await fs.writeFile(path.join(outside, "valuable.txt"), "secret", "utf8")
    const existing = path.join(root, "escape", "valuable.txt")

    expect(
      FSUtil.contains(root, path.resolve(root, "escape/valuable.txt")),
      "the premise of this test is gone — `contains` no longer accepts the escaping spelling",
    ).toBe(true)
    expect(FSUtil.containsCanonical(root, existing)).toBe(false)

    const prospective = path.join(root, "escape", "does-not-exist-yet.json")
    expect(FSUtil.containsCanonical(root, prospective)).toBe(false)

    const deep = path.join(root, "escape", "a", "b", "c.json")
    expect(FSUtil.containsCanonical(root, deep)).toBe(false)
  })

  test("ordinary paths, prospective paths and an internal link are still contained", async () => {
    await using tmp = await tmpdir()
    const root = path.join(tmp.path, "project")
    await fs.mkdir(path.join(root, "src"), { recursive: true })
    await fs.writeFile(path.join(root, "src", "index.ts"), "export {}", "utf8")

    expect(FSUtil.containsCanonical(root, path.join(root, "src", "index.ts"))).toBe(true)
    expect(FSUtil.containsCanonical(root, path.join(root, "src", "new-file.ts"))).toBe(true)
    expect(FSUtil.containsCanonical(root, path.join(root, "brand", "new", "tree", "f.json"))).toBe(true)
    expect(FSUtil.containsCanonical(root, root)).toBe(true)

    await fs.symlink(path.join(root, "src"), path.join(root, "alias"), DIR_LINK)
    expect(FSUtil.containsCanonical(root, path.join(root, "alias", "index.ts"))).toBe(true)
    expect(FSUtil.containsCanonical(root, path.join(root, "alias", "not-there-yet.ts"))).toBe(true)
  })

  test("a root reached through a link still contains its own files", async () => {
    await using tmp = await tmpdir()
    const real = path.join(tmp.path, "real-project")
    await fs.mkdir(path.join(real, "src"), { recursive: true })
    await fs.writeFile(path.join(real, "src", "index.ts"), "export {}", "utf8")
    const aliased = path.join(tmp.path, "aliased-project")
    await fs.symlink(real, aliased, DIR_LINK)

    expect(FSUtil.containsCanonical(aliased, path.join(aliased, "src", "index.ts"))).toBe(true)
    expect(FSUtil.containsCanonical(aliased, path.join(aliased, "src", "new.ts"))).toBe(true)
    expect(FSUtil.containsCanonical(aliased, path.join(tmp.path, "elsewhere.txt"))).toBe(false)
  })

  test("a `..` escape is refused, with and without an existing target", async () => {
    await using tmp = await tmpdir()
    const root = path.join(tmp.path, "project")
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(path.join(tmp.path, "sibling.txt"), "x", "utf8")

    expect(FSUtil.containsCanonical(root, path.resolve(root, "../sibling.txt"))).toBe(false)
    expect(FSUtil.containsCanonical(root, path.resolve(root, "../not-there.txt"))).toBe(false)
  })

  test("canonical() of a path whose ancestor is a FILE walks past it rather than throwing", async () => {
    await using tmp = await tmpdir()
    const root = path.join(tmp.path, "project")
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(path.join(root, "notes.txt"), "x", "utf8")

    expect(() => FSUtil.canonical(path.join(root, "notes.txt", "child.json"))).not.toThrow()
    expect(FSUtil.containsCanonical(root, path.join(root, "notes.txt", "child.json"))).toBe(true)
  })
})
