import { expect, test } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import { tmpdir } from "./fixture/tmpdir"

const FIXTURE = path.join(import.meta.dir, "fixture", "relative-home-child.ts")

async function run(launchDirectory: string, childDirectory: string, homeArgs: string[], env: Record<string, string>) {
  const { NOVACLAW_HOME: _inherited, ...rest } = process.env
  const child = Bun.spawn([process.execPath, FIXTURE, "parent", childDirectory, ...homeArgs], {
    cwd: launchDirectory,
    env: { ...rest, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (exitCode !== 0) throw new Error(`fixture exited ${exitCode}\n${stdout}\n${stderr}`)
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as { parent: string; child: string; childEnv: string }
}

test("a child started in another folder opens the same home as a parent given a relative --home", async () => {
  await using dir = await tmpdir()
  const launch = path.join(dir.path, "launch")
  const elsewhere = path.join(dir.path, "elsewhere")
  fsSync.mkdirSync(launch, { recursive: true })
  fsSync.mkdirSync(elsewhere, { recursive: true })
  const expected = path.join(launch, "hb2", "data")

  const fromFlag = await run(launch, elsewhere, ["--home", "hb2"], {})
  expect(fromFlag.parent).toBe(expected)
  expect(fromFlag.child).toBe(expected)
  expect(fromFlag.childEnv).toBe(path.join(launch, "hb2"))

  const fromEnv = await run(launch, elsewhere, [], { NOVACLAW_HOME: "hb2" })
  expect(fromEnv.parent).toBe(expected)
  expect(fromEnv.child).toBe(expected)
  expect(fsSync.existsSync(path.join(elsewhere, "hb2"))).toBe(false)
})

