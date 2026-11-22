import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ScratchTrash } from "@novaclaw/core/scratch/trash"
import { git, gitText, repo } from "./fixture/git"
import { tmpdir } from "./fixture/tmpdir"

test("a trash list cannot delete projects, directories, itself, or files behind junctions", async () => {
  await using temporary = await tmpdir()
  const scratch = path.join(temporary.path, "scratch")
  const project = path.join(temporary.path, "project")
  await fs.mkdir(scratch)
  await fs.mkdir(project)
  const outside = path.join(project, "project.txt")
  const inside = path.join(scratch, "stale.txt")
  await fs.writeFile(outside, "project")
  await fs.writeFile(inside, "scratch")
  const link = path.join(scratch, "linked-project")
  await fs.symlink(project, link, "junction")
  const trash = (await ScratchTrash.open(scratch))!
  await trash.write([outside, scratch, project, trash.list, link, path.join(link, "project.txt"), "stale.txt", inside])
  expect(await trash.scan(Date.now() + 1_000)).toEqual([inside])
  expect(await trash.removeListed(Date.now() + 1_000)).toEqual([inside])
  expect(await Bun.file(outside).text()).toBe("project")
  expect(await Bun.file(trash.list).exists()).toBe(true)
  expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
  expect((await fs.stat(scratch)).isDirectory()).toBe(true)
})

test("linked scratch roots and non-file trash lists refuse the whole operation", async () => {
  await using temporary = await tmpdir()
  const project = path.join(temporary.path, "project")
  const link = path.join(temporary.path, "scratch")
  await fs.mkdir(project)
  await fs.symlink(project, link, "junction")
  await expect(ScratchTrash.open(link)).rejects.toThrow("real directory")
  const trash = (await ScratchTrash.open(project))!
  await fs.mkdir(trash.list)
  await expect(trash.read()).rejects.toThrow("regular file")
  await expect(trash.write([])).rejects.toThrow("regular file")
})

test("missing listed files are harmless and touched or future-dated files survive", async () => {
  await using temporary = await tmpdir()
  const trash = (await ScratchTrash.open(temporary.path))!
  const target = path.join(temporary.path, "touched.txt")
  await fs.writeFile(target, "keep")
  await fs.utimes(target, 2_000, 2_000)
  await trash.write([path.join(temporary.path, "missing.txt"), target])
  expect(await trash.removeListed(1_000_000)).toEqual([])
  expect(await trash.scan(1_000_000)).toEqual([])
  expect(await Bun.file(target).text()).toBe("keep")
})

test("a scratch directory replaced after opening cannot redirect deletion into another folder", async () => {
  await using temporary = await tmpdir()
  const scratch = path.join(temporary.path, "scratch")
  const project = path.join(temporary.path, "project")
  await fs.mkdir(scratch)
  await fs.mkdir(project)
  const outside = path.join(project, "keep.txt")
  await fs.writeFile(outside, "keep")
  const trash = (await ScratchTrash.open(scratch))!
  await fs.rmdir(scratch)
  await fs.symlink(project, scratch, "junction")
  await expect(trash.removeListed(Date.now() + 1_000)).rejects.toThrow("changed during cleanup")
  await expect(trash.write([])).rejects.toThrow("changed during cleanup")
  expect(await Bun.file(outside).text()).toBe("keep")
  expect(await Bun.file(path.join(project, ScratchTrash.LIST_NAME)).exists()).toBe(false)
})

const repository = (folder: string) => repo(folder, { ".gitignore": "out/\n", "source.c": "int main;" })

test("a copied or extracted file counts from its arrival, not its old modification time", async () => {
  await using temporary = await tmpdir()
  const trash = (await ScratchTrash.open(temporary.path))!
  const extracted = path.join(temporary.path, "tool", "readme.txt")
  await fs.mkdir(path.dirname(extracted))
  await fs.writeFile(extracted, "extracted")
  await fs.utimes(extracted, 1_000, 1_000)
  expect(await trash.scan(Date.now() - 60_000)).toEqual([])
  expect(await trash.scan(Date.now() + 60_000)).toEqual([extracted])
})

test("a file a memo points at is never listed or deleted, in any spelling of its path", async () => {
  await using temporary = await tmpdir()
  const trash = (await ScratchTrash.open(temporary.path))!
  const lessons = path.join(temporary.path, "notes", "team-lessons.md")
  const stale = path.join(temporary.path, "old.log")
  await fs.mkdir(path.dirname(lessons))
  await fs.writeFile(lessons, "lessons")
  await fs.writeFile(stale, "log")
  const cutoff = Date.now() + 60_000
  const memos = ["See scratch/iris/notes/team-lessons.md (12 lessons)"]
  expect(await trash.scan(cutoff, memos)).toEqual([stale])
  await trash.write([lessons, stale])
  expect(await trash.removeListed(cutoff, [lessons.toUpperCase()])).toEqual([stale])
  expect(await Bun.file(lessons).text()).toBe("lessons")
})

test("a git worktree is one unit: idle and clean it goes whole with its branch kept, otherwise it stays whole", async () => {
  await using temporary = await tmpdir()
  const main = await repository(path.join(temporary.path, "project"))
  const scratch = path.join(temporary.path, "scratch")
  await fs.mkdir(scratch)
  const idle = path.join(scratch, "wt-idle")
  const dirty = path.join(scratch, "wt-dirty")
  const busy = path.join(scratch, "wt-busy")
  await git(main, "worktree", "add", "-q", "-b", "idle", idle)
  await git(main, "worktree", "add", "-q", "-b", "dirty", dirty)
  await git(main, "worktree", "add", "-q", "-b", "busy", busy)
  await fs.mkdir(path.join(idle, "out"))
  await fs.writeFile(path.join(idle, "out", "build.o"), "ignored output")
  await fs.writeFile(path.join(dirty, "source.c"), "uncommitted")
  await fs.utimes(path.join(busy, "source.c"), Date.now() / 1_000 + 3_600, Date.now() / 1_000 + 3_600)
  const standalone = await repository(path.join(scratch, "clone"))
  const loose = path.join(scratch, "notes.txt")
  await fs.writeFile(loose, "loose")
  const trash = (await ScratchTrash.open(scratch))!
  const cutoff = Date.now() + 60_000
  const listed = await trash.scan(cutoff)
  expect(listed).toEqual([loose, dirty + path.sep, idle + path.sep])
  await trash.write(listed)
  expect(await trash.removeListed(cutoff)).toEqual([loose, idle + path.sep])
  expect(await fs.stat(idle).then(() => true, () => false)).toBe(false)
  expect(await gitText(main, "branch", "--list", "idle")).toContain("idle")
  expect(await gitText(main, "worktree", "list")).not.toContain("wt-idle")
  expect(await Bun.file(path.join(dirty, "source.c")).text()).toBe("uncommitted")
  expect(await Bun.file(path.join(dirty, ".git")).exists()).toBe(true)
  expect(await Bun.file(path.join(busy, "source.c")).exists()).toBe(true)
  expect(await Bun.file(path.join(standalone, "source.c")).exists()).toBe(true)
})

test("individual files inside a git checkout are never deleted, even when listed", async () => {
  await using temporary = await tmpdir()
  const scratch = path.join(temporary.path, "scratch")
  const clone = await repository(path.join(scratch, "clone"))
  const trash = (await ScratchTrash.open(scratch))!
  const tracked = path.join(clone, "source.c")
  await trash.write([tracked, path.join(clone, ".git", "HEAD")])
  expect(await trash.removeListed(Date.now() + 60_000)).toEqual([])
  expect(await Bun.file(tracked).exists()).toBe(true)
})

test("empty folders left behind are pruned in one pass; recently made ones stay", async () => {
  await using temporary = await tmpdir()
  const trash = (await ScratchTrash.open(temporary.path))!
  const nested = path.join(temporary.path, "wt-emptied", "src", "deep")
  const fresh = path.join(temporary.path, "just-made")
  await fs.mkdir(nested, { recursive: true })
  await fs.mkdir(fresh)
  const cutoff = Date.now() + 60_000
  await fs.utimes(fresh, cutoff / 1_000 + 3_600, cutoff / 1_000 + 3_600)
  await trash.write([])
  await trash.removeListed(cutoff)
  expect(await fs.stat(path.join(temporary.path, "wt-emptied")).then(() => true, () => false)).toBe(false)
  expect((await fs.stat(fresh)).isDirectory()).toBe(true)
  expect((await fs.stat(temporary.path)).isDirectory()).toBe(true)
})

test("the saved folder is kept for good: never listed, never deleted even if listed, never pruned when empty", async () => {
  await using temporary = await tmpdir()
  const trash = (await ScratchTrash.open(temporary.path))!
  await trash.ensureSaved()
  const keeper = path.join(trash.saved, "portrait.png")
  const nested = path.join(trash.saved, "notes", "plan.md")
  const stale = path.join(temporary.path, "stale.txt")
  await fs.mkdir(path.dirname(nested), { recursive: true })
  for (const file of [keeper, nested, stale]) await fs.writeFile(file, "x")
  const later = Date.now() + 1_000
  expect(await trash.scan(later)).toEqual([stale])
  await trash.write([keeper, nested, path.join(trash.saved, "notes") + path.sep, stale])
  expect(await trash.removeListed(later)).toEqual([stale])
  expect(await Bun.file(keeper).text()).toBe("x")
  expect(await Bun.file(nested).text()).toBe("x")
  await fs.rm(path.join(trash.saved, "notes"), { recursive: true })
  await fs.rm(keeper)
  await trash.write([])
  await trash.removeListed(Date.now() + 1_000)
  expect((await fs.stat(trash.saved)).isDirectory(), "an empty saved folder was pruned").toBe(true)
})
