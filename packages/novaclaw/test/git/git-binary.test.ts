import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { binary } from "@novaclaw/core/git"
import type { AppProcess } from "@novaclaw/core/process"
import { Git } from "@/git"

const capture = () => {
  const commands: ChildProcess.Command[] = []
  const appProcess = {
    run: (command: ChildProcess.Command) =>
      Effect.sync(() => {
        commands.push(command)
        return {
          command,
          exitCode: 0,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          stdoutTruncated: false,
          stderrTruncated: false,
        }
      }),
  } as unknown as AppProcess.Interface
  return { appProcess, commands }
}

describe("Git.spawn executable", () => {
  test("hands the RESOLVED git to the spawner, not the bare literal", async () => {
    const { appProcess, commands } = capture()

    await Effect.runPromise(Git.spawn(appProcess, ["status", "--porcelain=v1"]) as Effect.Effect<unknown>)

    expect(commands).toHaveLength(1)
    const command = commands[0]
    if (!command) throw new Error("Git.spawn did not reach the spawner")
    if (command._tag !== "StandardCommand") throw new Error(`expected a standard spawn, got ${command._tag}`)
    expect(command.command).toBe(binary())
    expect(command.command.length).toBeGreaterThan(0)
    expect(command.args.slice(0, Git.CONFIG_ARGS.length)).toEqual([...Git.CONFIG_ARGS])
    expect(command.args.slice(Git.CONFIG_ARGS.length)).toEqual(["status", "--porcelain=v1"])
  })

  test("the resolver is the one that can name a bundled git (negative control on the resolver)", () => {
    const resolved = binary()
    expect(typeof resolved).toBe("string")
    expect(resolved).not.toBe("")
    if (process.platform === "win32") expect(resolved.toLowerCase()).toContain("git")
  })
})
