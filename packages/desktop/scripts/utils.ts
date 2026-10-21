import path from "node:path"

export { resolveChannel } from "@novaclaw/script/channel"
export type { Channel } from "@novaclaw/script/channel"

export async function canonicalVersion(): Promise<string> {
  const rootPkg = path.resolve(import.meta.dir, "../../../package.json")
  const version = (await Bun.file(rootPkg).json()).version
  if (typeof version !== "string" || version.length === 0)
    throw new Error(`the root package.json has no "version" — it is the single source of truth`)
  return version
}
