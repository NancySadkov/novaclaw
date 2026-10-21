import os from "node:os"
import fsSync from "node:fs"
import path from "node:path"

const APP = "novaclaw"
const scenario = process.argv[2] ?? ""
const sandbox = process.env["POISON_SANDBOX"]
if (sandbox === undefined || sandbox.trim() === "") throw new Error("POISON_SANDBOX is required")

const home = path.join(sandbox, "home")
const guarded = path.join(sandbox, "guarded")
const unguarded = path.join(sandbox, "unguarded")
const sandboxTmp = path.join(sandbox, "tmp")
for (const dir of [home, guarded, unguarded, sandboxTmp]) fsSync.mkdirSync(dir, { recursive: true })

for (const key of [
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "NOVACLAW_HOME",
  "NOVACLAW_TEST_HOME",
  "NOVACLAW_CONFIG_DIR",
  "NOVACLAW_SCRATCH_ROOT",
  "NOVACLAW_DB",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
])
  delete process.env[key]

process.env["HOME"] = home
process.env["USERPROFILE"] = home
process.env["TMPDIR"] = sandboxTmp
process.env["TMP"] = sandboxTmp
process.env["TEMP"] = sandboxTmp

let osHome: string | undefined = home
// @ts-expect-error deliberate: the platform half of this bug is os.homedir() answering with nothing.
os.homedir = () => osHome

switch (scenario) {
  case "xdg-literal-undefined":
    process.env["XDG_DATA_HOME"] = String(undefined)
    process.env["XDG_CONFIG_HOME"] = String(undefined)
    process.env["XDG_CACHE_HOME"] = String(undefined)
    process.env["XDG_STATE_HOME"] = String(undefined)
    break
  case "empty-homedir":
    osHome = ""
    delete process.env["HOME"]
    delete process.env["USERPROFILE"]
    break
  case "novaclaw-home-undefined":
    process.env["NOVACLAW_HOME"] = String(undefined)
    break
  case "temp-undefined":
    process.env["TMPDIR"] = String(undefined)
    process.env["TMP"] = String(undefined)
    process.env["TEMP"] = String(undefined)
    process.env["SystemRoot"] = sandbox
    process.env["windir"] = sandbox
    break
  default:
    throw new Error(`unknown scenario ${JSON.stringify(scenario)}`)
}

process.chdir(unguarded)
const twinTarget = ((): string => {
  if (scenario === "temp-undefined") return path.join(String(os.tmpdir()), APP)
  const rawHome = osHome || process.env["USERPROFILE"] || process.env["HOME"]
  const rawData =
    process.env["NOVACLAW_HOME"] ??
    process.env["XDG_DATA_HOME"] ??
    (rawHome ? path.join(rawHome, ".local", "share") : undefined)
  return path.join(String(rawData), APP)
})()
let twinCreated = false
try {
  fsSync.mkdirSync(twinTarget, { recursive: true })
  twinCreated = true
} catch {
  twinCreated = false
}

process.chdir(guarded)
const { Global } = await import("@novaclaw/core/global")
const { Scratch } = await import("@novaclaw/core/scratch")

let resolved: Record<string, string> = {}
let status: ReturnType<typeof Global.directoryStatus> | undefined
let resolveError: string | undefined
try {
  resolved = {
    data: Global.Path.data,
    cache: Global.Path.cache,
    config: Global.Path.config,
    state: Global.Path.state,
    log: Global.Path.log,
    repos: Global.Path.repos,
    bin: Global.Path.bin,
    tmp: Global.Path.tmp,
    scratch: Scratch.root(),
  }
  status = Global.directoryStatus()
} catch (error) {
  resolveError = String(error)
}
if (resolveError === undefined) {
  try {
    await Scratch.ensure()
  } catch {
    /* an unwritable fallback is not what this fixture measures; the disk scan below is */
  }
}

const straysUnder = (dir: string): string[] => {
  const found: string[] = []
  const walk = (at: string, depth: number) => {
    if (depth > 8) return
    let entries: fsSync.Dirent[]
    try {
      entries = fsSync.readdirSync(at, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name)
      if (entry.name === "undefined" || entry.name === "null") found.push(full)
      if (entry.isDirectory()) walk(full, depth + 1)
    }
  }
  walk(dir, 0)
  return found
}

process.stdout.write(
  JSON.stringify({
    scenario,
    twin: { target: twinTarget, created: twinCreated, strays: straysUnder(unguarded) },
    resolved,
    status,
    resolveError,
    strays: [...straysUnder(guarded), ...straysUnder(home), ...straysUnder(sandboxTmp)],
  }) + "\n",
)
