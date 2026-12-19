import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Visceral } from "@novaclaw/core/visceral"
import { Touch } from "@novaclaw/core/visceral/touch"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { VisceralCommands } from "@novaclaw/core/visceral/commands"

const root = mkdtempSync(path.join(tmpdir(), "visceral-commands-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const bash = { name: "bash", description: "Execute command", inputSchema: { type: "object", properties: { command: { type: "string" } } } }
const builtIn = Visceral.enabled({ ...Visceral.NONE, touch: Touch.PALETTE, calc: true })
const toolViscerals = VisceralTools.definitions([bash], builtIn)
const commands = VisceralTools.commandDefinitions(["git", "python3", "apt-get", "touch"], [...builtIn, ...toolViscerals])
const all = [...builtIn, ...toolViscerals, ...commands]
const arity = Visceral.arityOf(all)
const callsIn = (written: string) => VisceralScan.calls(written, arity, { strangers: true })
const shellOf = (written: string) => {
  const [found] = callsIn(written)
  return found === undefined ? undefined : VisceralTools.native([...toolViscerals, ...commands], found)
}

describe("a command on the PATH is a visceral of its own", () => {
  test("the command runs in the shell exactly as written, with the shell's soft deadline", () => {
    expect(shellOf("~git status --short~")).toEqual({
      name: "bash",
      input: { command: "git status --short", timeout: VisceralTools.SHELL_SOFT_DEADLINE_MS },
      visceral: VisceralTools.SHELL,
    })
    expect(shellOf("~python3 -c `print(1)`~")).toMatchObject({ input: { command: "python3 -c `print(1)`" } })
    expect(shellOf("~apt-get -v~")).toMatchObject({ input: { command: "apt-get -v" } })
  })

  test("a visceral keeps its name; the command of that name is reached through backticks", () => {
    expect(commands.map((command) => command.name)).not.toContain("touch")
    expect(shellOf("~`touch` notes.txt~")).toMatchObject({ input: { command: "touch notes.txt" }, visceral: "shell" })
  })

  test("a word that is not a command is refused by name, and a quoted placeholder stays prose", () => {
    expect(callsIn("a ~gitx status~ and ~`touch` <file>~")).toMatchObject([{ name: "gitx", problem: "Nothing ran: there is no ~~gitx~~" }])
  })

  test("the prompt names the bin folder and lists no command one by one", () => {
    const prompt = VisceralTools.promptSection([...toolViscerals, ...commands], "/scratch/bin")!
    expect(prompt).toContain("A script you save in /scratch/bin becomes a visceral of its own")
    expect(prompt).not.toContain("~apt-get")
    expect(callsIn(prompt).filter((call) => call.problem === undefined).map((call) => call.source)).toEqual([
      "~shell `ls -la`~",
      "~git status~",
      "~shell `git status`~",
    ])
  })

  test("🔴 a script added in the same clock tick as the last listing is still found", async () => {
    const bin = path.join(root, "same-tick")
    mkdirSync(bin)
    const frozen = new Date(Date.now() - 1_000)
    utimesSync(bin, frozen, frozen)
    expect(await VisceralCommands.namesIn(bin)).toEqual([])
    const file = path.join(bin, process.platform === "win32" ? "late.exe" : "late")
    writeFileSync(file, "#!/bin/sh\n")
    chmodSync(file, 0o755)
    utimesSync(bin, frozen, frozen)
    expect(await VisceralCommands.namesIn(bin)).toEqual(["late"])
  })

  test("the index finds runnable files on the search path and notices a new script", async () => {
    const bin = path.join(root, "bin")
    mkdirSync(bin)
    const tool = path.join(root, "tools")
    mkdirSync(tool)
    const runnable = (folder: string, file: string) => {
      writeFileSync(path.join(folder, file), "#!/bin/sh\necho hi\n")
      chmodSync(path.join(folder, file), 0o755)
    }
    runnable(tool, process.platform === "win32" ? "Grep.exe" : "grep")
    writeFileSync(path.join(tool, "notes.txt"), "not a command")
    const searchPath = VisceralCommands.pathWith(bin, tool)
    expect(await VisceralCommands.index(searchPath)).toEqual(["grep"])
    runnable(bin, "deploy-site")
    expect(await VisceralCommands.index(searchPath)).toEqual(["deploy-site", "grep"])
  })
})
