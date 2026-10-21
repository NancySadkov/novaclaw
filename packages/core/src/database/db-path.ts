export * as DatabasePath from "./db-path"

import { isAbsolute, join } from "path"
import { Flag } from "../flag/flag"
import { Global } from "../global"
import { InstallationChannel } from "../installation/version"
import { displayPath } from "../util/path"

const refuseRealDatabaseUnderTest = () => {
  if (process.env.NODE_ENV !== "test") return
  throw new Error(
    "Refusing to open the real instance database from a test run. NODE_ENV=test and no NOVACLAW_DB " +
      "was set, which means test/preload.ts did not load — usually a runner started from the wrong " +
      "directory. Set NOVACLAW_DB=:memory: (or an explicit file) if this run genuinely needs one. " +
      "Test fixtures have twice been written into the owner's real store this way.",
  )
}

export function halfIsolationWarning(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!Flag.NOVACLAW_DB) return undefined
  if (env.NOVACLAW_HOME || env.XDG_DATA_HOME) return undefined
  return (
    `NOVACLAW_DB moves only the database file (${Flag.NOVACLAW_DB}); the rest of the instance — ` +
    `memory, adhoc tools, plugins, scratch and the log under ${displayPath(Global.Path.data)}, and the config dir — ` +
    `is still the real one. For a whole isolated instance set NOVACLAW_HOME (or pass --home).`
  )
}

let warnedHalfIsolation = false

export const channelDbDisabled = () =>
  process.env.NOVACLAW_DISABLE_CHANNEL_DB === "1" || process.env.NOVACLAW_DISABLE_CHANNEL_DB === "true"

export const realFile = () => join(Global.Path.data, "novaclaw.db")

export const instanceDatabaseFile = (input: {
  readonly channel: string
  readonly disableChannelDb: boolean
  readonly data: string
}) =>
  input.disableChannelDb || ["latest", "beta", "prod"].includes(input.channel)
    ? join(input.data, "novaclaw.db")
    : join(input.data, `novaclaw-${input.channel.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`)

export const databaseNotice = (input: { readonly file: string; readonly real: string }): readonly string[] => {
  const lines = [`novaclaw server database ${input.file}`]
  if (input.file === input.real) return lines
  return [
    ...lines,
    `⚠️ that is a CHANNEL catalog, not this instance's real database (${input.real}). ` +
      `Set NOVACLAW_DISABLE_CHANNEL_DB=1 — the desktop app does this for every unpackaged run — to serve the real one.`,
  ]
}

export function path() {
  if (Flag.NOVACLAW_DB) {
    if (!warnedHalfIsolation && process.env.NODE_ENV !== "test") {
      warnedHalfIsolation = true
      const warning = halfIsolationWarning()
      if (warning) console.warn(warning)
    }
    if (Flag.NOVACLAW_DB === ":memory:" || isAbsolute(Flag.NOVACLAW_DB)) return Flag.NOVACLAW_DB
    return join(Global.Path.data, Flag.NOVACLAW_DB)
  }
  refuseRealDatabaseUnderTest()
  return instanceDatabaseFile({
    channel: InstallationChannel,
    disableChannelDb: channelDbDisabled(),
    data: Global.Path.data,
  })
}
