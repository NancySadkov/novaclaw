#!/usr/bin/env bun


import { mkdtemp, rm } from "node:fs/promises"
import path from "path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

const nodeExe = Bun.which("node")
if (!nodeExe) {
  console.warn("WARNING: no `node` on PATH — SKIPPING the sidecar boot smoke. The split bundle is UNVERIFIED.")
  process.exit(0)
}

const runSmoke = async () => {
  const home = await mkdtemp(path.join(tmpdir(), "novaclaw-sidecar-smoke-"))
  const env: Record<string, string | undefined> = {
    ...process.env,
    NOVACLAW_HOME: home,
    NOVACLAW_DB: path.join(home, "novaclaw.db"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    NODE_PATH: path.resolve(dir, "../desktop/node_modules"),
    NOVACLAW_PORTABLE_GIT_PATH: path.resolve(dir, "../desktop/resources/third-party/portable-git"),
    NOVACLAW_W64DEVKIT_PATH: path.resolve(dir, "../desktop/resources/third-party/w64devkit"),
    NOVACLAW_IMAGEMAGICK_PATH: path.resolve(dir, "../desktop/resources/third-party/imagemagick"),
    NOVACLAW_RIPGREP_PATH: path.resolve(dir, "../desktop/resources/third-party/ripgrep/rg.exe"),
  }
  delete env.NOVACLAW_SERVER_PASSWORD
  delete env.NOVACLAW_SERVER_USERNAME
  try {
    const result = Bun.spawnSync([nodeExe, "--experimental-sqlite", "./script/node-sidecar-smoke.mjs", "./dist/node/node.js"], {
      stdout: "inherit",
      stderr: "inherit",
      env,
    })
    return result.exitCode
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const SMOKE_WEDGED = 3
let code = await runSmoke()
if (code === SMOKE_WEDGED) {
  console.warn("Node sidecar smoke WEDGED (timed out) — retrying once on a fresh home.")
  code = await runSmoke()
}
if (code === SMOKE_WEDGED)
  throw new Error(
    "Node sidecar smoke timed out twice — the step is wedging, not the bundle failing. " +
      "Run `node script/node-sidecar-smoke.mjs ./dist/node/node.js` directly to see where it stops.",
  )
if (code !== 0) throw new Error("Node sidecar smoke failed — the built bundle does not serve")

console.log("Sidecar verification complete")
