#!/usr/bin/env bun
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const BIN = path.join(import.meta.dir, "target", "release", process.platform === "win32" ? "novaclaw-watchdog.exe" : "novaclaw-watchdog")
const BUN = process.execPath
if (!existsSync(BIN)) {
  console.error(`FAIL: build the binary first — cargo build --release  (looked for ${BIN})`)
  process.exit(1)
}

let failures = 0
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `   ${detail}` : ""}`)
  if (!ok) failures++
}

const childScript = (stateDir: string, body: string) => {
  const file = path.join(stateDir, "child.ts")
  writeFileSync(
    file,
    `import { appendFileSync, writeFileSync } from "node:fs"\n` +
      `const state = ${JSON.stringify(stateDir)}\n` +
      `const runs = ${JSON.stringify(path.join(stateDir, "runs.log"))}\n` +
      `appendFileSync(runs, "x")\n` +
      `const n = require("node:fs").readFileSync(runs, "utf8").length\n` +
      body,
  )
  return file
}

const runs = (stateDir: string) => {
  try {
    return readFileSync(path.join(stateDir, "runs.log"), "utf8").length
  } catch {
    return 0
  }
}

const supervise = async (stateDir: string, child: string, ms: number) => {
  const proc = Bun.spawn([BIN, "--state", stateDir, "--", BUN, child], { stdout: "pipe", stderr: "pipe" })
  const done = proc.exited
  const timer = setTimeout(() => {
    if (process.platform === "win32") Bun.spawnSync(["taskkill", "/pid", String(proc.pid), "/f", "/t"], { stdout: "ignore", stderr: "ignore" })
    else proc.kill()
  }, ms)
  const code = await done
  clearTimeout(timer)
  return { code, stderr: await new Response(proc.stderr).text() }
}

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "wd-"))

{
  const dir = tmp()
  const child = childScript(dir, `process.exit(1)\n`)
  await supervise(dir, child, 6_000)
  const n = runs(dir)
  check("a crashing child is restarted repeatedly", n >= 3, `started ${n}x in 6s`)
  rmSync(dir, { recursive: true, force: true })
}

{
  const dir = tmp()
  const child = childScript(dir, `process.exit(0)\n`)
  await supervise(dir, child, 5_000)
  const n = runs(dir)
  check("exit 0 with no intent is treated as a crash, not a shutdown", n >= 2, `started ${n}x`)
  rmSync(dir, { recursive: true, force: true })
}

{
  const dir = tmp()
  const child = childScript(
    dir,
    `writeFileSync(state + "/exit-intent.json.tmp", JSON.stringify({ kind: "shutdown" }))\n` +
      `require("node:fs").renameSync(state + "/exit-intent.json.tmp", state + "/exit-intent.json")\n` +
      `process.exit(77)\n`,
  )
  const started = Date.now()
  const { code } = await supervise(dir, child, 8_000)
  const elapsed = Date.now() - started
  const n = runs(dir)
  check("a shutdown intent + code 77 stops the watchdog", n === 1 && code === 0, `started ${n}x, watchdog exit ${code}`)
  check("…and it stops promptly rather than waiting out the timeout", elapsed < 6_000, `${elapsed}ms`)
  rmSync(dir, { recursive: true, force: true })
}

{
  const dir = tmp()
  const child = childScript(
    dir,
    `if (n === 1) {\n` +
      `  writeFileSync(state + "/exit-intent.json.tmp", JSON.stringify({ kind: "dormant", wakeAtMs: Date.now() + 3000 }))\n` +
      `  require("node:fs").renameSync(state + "/exit-intent.json.tmp", state + "/exit-intent.json")\n` +
      `  process.exit(77)\n` +
      `}\n` +
      `await new Promise(() => {})\n`, // the second start stays alive so we can time the gap
  )
  const started = Date.now()
  await supervise(dir, child, 9_000)
  const n = runs(dir)
  check("a dormant child is restarted after its stated delay", n === 2, `started ${n}x`)
  rmSync(dir, { recursive: true, force: true })
  void started
}

{
  const dir = tmp()
  writeFileSync(path.join(dir, "exit-intent.json"), JSON.stringify({ kind: "shutdown" }))
  const child = childScript(dir, `process.exit(1)\n`)
  await supervise(dir, child, 5_000)
  const n = runs(dir)
  check("a pre-existing intent file does not stop a crashing child being restarted", n >= 2, `started ${n}x`)
  rmSync(dir, { recursive: true, force: true })
}

console.log(failures === 0 ? "\nALL LIVE CASES PASSED" : `\n${failures} LIVE CASE(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
