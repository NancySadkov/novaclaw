import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const PREVIOUS = process.env["NOVACLAW_SCRATCH_ROOT"]
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-scratch-rename-"))
process.env["NOVACLAW_SCRATCH_ROOT"] = ROOT
afterAll(() => {
  if (PREVIOUS === undefined) delete process.env["NOVACLAW_SCRATCH_ROOT"]
  else process.env["NOVACLAW_SCRATCH_ROOT"] = PREVIOUS
  fs.rmSync(ROOT, { recursive: true, force: true })
})

const { Scratch } = await import("@novaclaw/core/scratch")

const real = (target: string) => fs.realpathSync.native(target).toLowerCase()
const isLink = (target: string) => fs.lstatSync(target).isSymbolicLink()
const seed = (agentID: string) => {
  fs.mkdirSync(path.join(ROOT, agentID), { recursive: true })
  fs.writeFileSync(path.join(ROOT, agentID, "notes.md"), `notes of ${agentID}\n`)
}

describe("an officer's scratch folder follows the officer's name", () => {
  test("a rename moves the folder and keeps the old name and the id as aliases", () => {
    seed("xenia")
    const moved = Scratch.settle("xenia", "Elara")
    expect(moved.kind).toBe("moved")
    expect(Scratch.forAgent("xenia")).toBe(path.join(ROOT, "elara"))
    expect(isLink(path.join(ROOT, "elara"))).toBeFalse()
    expect(fs.readFileSync(path.join(ROOT, "elara", "notes.md"), "utf8")).toBe("notes of xenia\n")
    expect(isLink(path.join(ROOT, "xenia"))).toBeTrue()
    expect(fs.readFileSync(path.join(ROOT, "xenia", "notes.md"), "utf8")).toBe("notes of xenia\n")
    expect(Scratch.sameFolder(path.join(ROOT, "xenia"), Scratch.forAgent("xenia"))).toBeTrue()
    expect(Scratch.pathsFor("xenia").map((entry) => path.basename(entry)).sort()).toEqual(["elara", "xenia"])
  })

  test("settling again changes nothing", () => {
    expect(Scratch.settle("xenia", "Elara").kind).toBe("unchanged")
    expect(Scratch.forAgent("xenia")).toBe(path.join(ROOT, "elara"))
  })

  test("a second rename re-points every alias, and renaming back restores the original folder", () => {
    expect(Scratch.settle("xenia", "Ella").kind).toBe("moved")
    for (const alias of ["xenia", "elara"]) expect(real(path.join(ROOT, alias))).toBe(real(path.join(ROOT, "ella")))
    expect(Scratch.settle("xenia", "Xenia").kind).toBe("moved")
    expect(isLink(path.join(ROOT, "xenia"))).toBeFalse()
    for (const alias of ["elara", "ella"]) expect(real(path.join(ROOT, alias))).toBe(real(path.join(ROOT, "xenia")))
    expect(fs.readFileSync(path.join(ROOT, "xenia", "notes.md"), "utf8")).toBe("notes of xenia\n")
  })

  test("after a restart (empty registry) the officer still finds its renamed folder", () => {
    seed("theron")
    expect(Scratch.settle("theron", "Orion").kind).toBe("moved")
    Scratch.forget("theron")
    expect(Scratch.forAgent("theron")).toBe(path.join(ROOT, "theron"))
    expect(fs.existsSync(path.join(Scratch.forAgent("theron"), "notes.md"))).toBeTrue()
    expect(Scratch.settle("theron", "Orion").kind).toBe("unchanged")
    expect(Scratch.forAgent("theron")).toBe(path.join(ROOT, "orion"))
  })

  test("a name already taken by another folder gets the officer's id appended", () => {
    seed("nova")
    seed("myron")
    expect(Scratch.settle("myron", "Nova").kind).toBe("moved")
    expect(Scratch.forAgent("myron")).toBe(path.join(ROOT, "nova-myron"))
    expect(fs.readFileSync(path.join(ROOT, "nova", "notes.md"), "utf8")).toBe("notes of nova\n")
  })

  test("a name with no usable letters keeps the id", () => {
    seed("aris")
    expect(Scratch.settle("aris", "???").kind).toBe("unchanged")
    expect(Scratch.forAgent("aris")).toBe(path.join(ROOT, "aris"))
  })

  test("a brand-new officer gets a folder under its name, with the id as an alias", async () => {
    expect(Scratch.settle("kallis", "Vesper").kind).toBe("unchanged")
    const created = await Scratch.ensureForAgent("kallis")
    expect(created).toBe(path.join(ROOT, "vesper"))
    expect(isLink(path.join(ROOT, "kallis"))).toBeTrue()
    expect(real(path.join(ROOT, "kallis"))).toBe(real(created))
  })

  test.if(process.platform === "win32")("a folder in use is held, keeps working, and moves once it is free", async () => {
    seed("lamprias")
    const busy = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], {
      cwd: path.join(ROOT, "lamprias"),
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      await Bun.sleep(300)
      const held = Scratch.settle("lamprias", "Ione")
      expect(held.kind).toBe("held")
      expect(Scratch.forAgent("lamprias")).toBe(path.join(ROOT, "lamprias"))
      expect(fs.existsSync(path.join(ROOT, "lamprias", "notes.md"))).toBeTrue()
    } finally {
      busy.kill()
      await busy.exited
    }
    expect(Scratch.settle("lamprias", "Ione").kind).toBe("moved")
    expect(Scratch.forAgent("lamprias")).toBe(path.join(ROOT, "ione"))
  })

  test("slugs are plain lowercase letters and digits", () => {
    expect(Scratch.slugOf("Élara  Vane")).toBe("elara-vane")
    expect(Scratch.slugOf("  --R2-D2!! ")).toBe("r2-d2")
    expect(Scratch.slugOf("")).toBe("")
  })
})
