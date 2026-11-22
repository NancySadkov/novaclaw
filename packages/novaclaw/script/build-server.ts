#!/usr/bin/env bun
import path from "node:path"

const args = process.argv.slice(2)
const script = import.meta.dir
const pkg = path.resolve(script, "..")
const repo = path.resolve(pkg, "..", "..")

const run = (command: string[], cwd: string, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync(command, {
    cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, ...env },
  })
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
}

if (process.platform === "win32") {
  run(["cmd", "/d", "/c", path.join(script, "build-server.bat"), ...args], pkg)
  process.exit(0)
}

if (!args.includes("--reuse-web-ui") && !args.includes("--skip-embed-web-ui"))
  run([process.execPath, "x", "vite", "build"], path.join(repo, "packages", "app"))

const buildDirectory =
  process.env.NOVACLAW_SERVER_BUILD_DIR ?? path.join(repo, "tmp", `server-build-${process.pid}-${Date.now()}`)
const env = { NOVACLAW_SERVER_BUILD_DIR: buildDirectory }
run([process.execPath, "--smol", "script/build.ts", "--prepare-bundle", "--reuse-web-ui", ...args], pkg, env)
run([process.execPath, "script/bundle-server.mjs", path.join(buildDirectory, "plan.json")], pkg, env)
run([process.execPath, "--smol", "script/build.ts", "--compile-bundle", ...args], pkg, env)
