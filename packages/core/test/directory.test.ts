import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Directory } from "@novaclaw/core/util/directory"

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-directory-"))
const readOnly = (folder: string, on: boolean) => Bun.spawnSync(["attrib", on ? "+R" : "-R", folder])
afterAll(() => {
  readOnly(path.join(ROOT, "downloads"), false)
  fs.rmSync(ROOT, { recursive: true, force: true })
})

describe("Directory makes sure a folder exists", () => {
  test.if(process.platform === "win32")("an existing read-only folder, as Windows marks Downloads, counts as there", async () => {
    const folder = path.join(ROOT, "downloads")
    fs.mkdirSync(folder)
    readOnly(folder, true)
    expect(() => fs.mkdirSync(folder, { recursive: true }), "the Bun bug this helper exists for").toThrow()
    expect(() => Directory.ensureSync(folder)).not.toThrow()
    await Directory.ensure(folder)
    expect(fs.statSync(folder).isDirectory()).toBeTrue()
  })

  test("a missing folder is made, with its parents", async () => {
    Directory.ensureSync(path.join(ROOT, "a", "b"))
    await Directory.ensure(path.join(ROOT, "c", "d"))
    expect(fs.statSync(path.join(ROOT, "a", "b")).isDirectory()).toBeTrue()
    expect(fs.statSync(path.join(ROOT, "c", "d")).isDirectory()).toBeTrue()
  })

  test("a file where the folder should be is still an error", async () => {
    const file = path.join(ROOT, "taken")
    fs.writeFileSync(file, "x")
    expect(() => Directory.ensureSync(file)).toThrow()
    await expect(Directory.ensure(file)).rejects.toThrow()
  })
})
