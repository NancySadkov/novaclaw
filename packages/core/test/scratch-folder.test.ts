import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PREVIOUS = process.env["NOVACLAW_SCRATCH_ROOT"]
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-scratch-folder-"))
process.env["NOVACLAW_SCRATCH_ROOT"] = ROOT
afterAll(() => {
  if (PREVIOUS === undefined) delete process.env["NOVACLAW_SCRATCH_ROOT"]
  else process.env["NOVACLAW_SCRATCH_ROOT"] = PREVIOUS
  fs.rmSync(ROOT, { recursive: true, force: true })
})

const { Scratch } = await import("@novaclaw/core/scratch")

const isLink = (target: string) => fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true
const link = (target: string, at: string) =>
  fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir")
const seed = (folder: string, owner: string) => {
  fs.mkdirSync(path.join(ROOT, folder), { recursive: true })
  fs.writeFileSync(path.join(ROOT, folder, "notes.md"), `notes of ${owner}\n`)
}

describe("an officer's scratch folder is permanent, under its id", () => {
  test("the folder is the id, whatever the officer is called, and making it twice is harmless", async () => {
    expect(Scratch.forAgent("agt_6c4b")).toBe(path.join(ROOT, "agt_6c4b"))
    expect(await Scratch.ensureForAgent("agt_6c4b")).toBe(path.join(ROOT, "agt_6c4b"))
    fs.writeFileSync(path.join(ROOT, "agt_6c4b", "baseline.txt"), "kept\n")
    expect(await Scratch.ensureForAgent("agt_6c4b")).toBe(path.join(ROOT, "agt_6c4b"))
    expect(fs.existsSync(path.join(ROOT, "agt_6c4b", Scratch.SAVED_FOLDER))).toBeTrue()
    expect(fs.readFileSync(path.join(ROOT, "agt_6c4b", "baseline.txt"), "utf8")).toBe("kept\n")
  })

  test("a folder the officer made by hand under a name never changes where its scratch is", () => {
    seed("daedalus", "the officer, by hand")
    for (let restart = 0; restart < 3; restart++) {
      expect(Scratch.restore("agt_6c4b").kind).toBe("unchanged")
      expect(Scratch.forAgent("agt_6c4b")).toBe(path.join(ROOT, "agt_6c4b"))
    }
    expect(fs.readFileSync(path.join(ROOT, "agt_6c4b", "baseline.txt"), "utf8")).toBe("kept\n")
  })

  test("a folder once renamed after the officer moves back under the id, and its aliases go", () => {
    seed("elara", "xenia")
    link(path.join(ROOT, "elara"), path.join(ROOT, "xenia"))
    link(path.join(ROOT, "elara"), path.join(ROOT, "ella"))
    const restored = Scratch.restore("xenia")
    expect(restored.kind).toBe("restored")
    expect(isLink(path.join(ROOT, "xenia"))).toBeFalse()
    expect(fs.readFileSync(path.join(ROOT, "xenia", "notes.md"), "utf8")).toBe("notes of xenia\n")
    expect(fs.existsSync(path.join(ROOT, "elara"))).toBeFalse()
    expect(fs.existsSync(path.join(ROOT, "ella"))).toBeFalse()
    expect(Scratch.restore("xenia").kind).toBe("unchanged")
  })

  test("a link left pointing at nothing is dropped, so the officer gets a fresh folder", async () => {
    link(path.join(ROOT, "gone"), path.join(ROOT, "orion"))
    expect(Scratch.restore("orion").kind).toBe("unchanged")
    expect(isLink(path.join(ROOT, "orion"))).toBeFalse()
    expect(await Scratch.ensureForAgent("orion")).toBe(path.join(ROOT, "orion"))
  })

  test.if(process.platform === "win32")("a folder in use is held, keeps working through its link, and moves once free", async () => {
    seed("ione", "lamprias")
    link(path.join(ROOT, "ione"), path.join(ROOT, "lamprias"))
    const busy = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], {
      cwd: path.join(ROOT, "ione"),
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      await Bun.sleep(300)
      expect(Scratch.restore("lamprias").kind).toBe("held")
      expect(fs.existsSync(path.join(Scratch.forAgent("lamprias"), "notes.md"))).toBeTrue()
    } finally {
      busy.kill()
      await busy.exited
    }
    expect(Scratch.restore("lamprias").kind).toBe("restored")
    expect(isLink(path.join(ROOT, "lamprias"))).toBeFalse()
  })
})
