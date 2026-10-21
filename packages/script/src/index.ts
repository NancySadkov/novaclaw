import semver from "semver"
import path from "path"

import { resolveChannel } from "./channel"

const rootPkgPath = path.resolve(import.meta.dir, "../../../package.json")
const rootPkg = await Bun.file(rootPkgPath).json()
const expectedBunVersion = rootPkg.packageManager?.split("@")[1]

if (!expectedBunVersion) {
  throw new Error("packageManager field not found in root package.json")
}

const expectedBunVersionRange = `^${expectedBunVersion}`

if (!semver.satisfies(process.versions.bun, expectedBunVersionRange)) {
  throw new Error(`This script requires bun@${expectedBunVersionRange}, but you are using bun@${process.versions.bun}`)
}

const env = {
  NOVACLAW_VERSION: process.env["NOVACLAW_VERSION"],
  NOVACLAW_RELEASE: process.env["NOVACLAW_RELEASE"],
}

const CHANNEL = resolveChannel()
const IS_PREVIEW = CHANNEL !== "prod"

const VERSION = env.NOVACLAW_VERSION ?? rootPkg.version

if (typeof VERSION !== "string" || VERSION.length === 0)
  throw new Error(`the root package.json has no "version" — it is the single source of truth`)

const team = ["novaclaw", "novaclaw-agent[bot]"]

export const Script = {
  get channel() {
    return CHANNEL
  },
  get version() {
    return VERSION
  },
  get preview() {
    return IS_PREVIEW
  },
  get release(): boolean {
    return !!env.NOVACLAW_RELEASE
  },
  get team() {
    return team
  },
}
console.log(`novaclaw script`, JSON.stringify(Script, null, 2))
