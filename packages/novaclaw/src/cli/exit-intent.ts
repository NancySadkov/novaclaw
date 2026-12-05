export * as ExitIntent from "./exit-intent"

import { Directory } from "@novaclaw/core/util/directory"
import { renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { containsCanonical } from "@novaclaw/core/util/canonical-path"
import { Global } from "@novaclaw/core/global"


export const EXIT_CODE = 77

export const VAR = "NOVACLAW_WATCHDOG_STATE"

export const trustedStateRoots = (): readonly string[] => [
  Global.Path.data,
  Global.Path.cache,
  Global.Path.config,
  Global.Path.state,
  Global.Path.tmp,
]

export const isTrustedStateDir = (dir: string, trustedRoots?: readonly string[]): boolean => {
  if (!path.isAbsolute(dir)) return false
  try {
    return (trustedRoots ?? trustedStateRoots()).some((root) => path.isAbsolute(root) && containsCanonical(root, dir))
  } catch {
    return false
  }
}

export const stateDir = (
  env: Record<string, string | undefined> = process.env,
  trustedRoots?: readonly string[],
): string | undefined => {
  const dir = env[VAR]
  return dir === undefined || dir === "" || !isTrustedStateDir(dir, trustedRoots) ? undefined : dir
}

export const childEnv = (env: Record<string, string | undefined> = process.env): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (key !== VAR && value !== undefined) out[key] = value
  return out
}

export type Intent =
  | { readonly kind: "shutdown" }
  /** Come back immediately — a binary replacement, or an operator-requested bounce. */
  | { readonly kind: "restart" }
  /**
   * Come back at an absolute instant.
   *
   * ⚠️ Absolute, not a duration: *"be back at nine"* survives the watchdog itself being restarted,
   * where a duration would restart its own countdown.
   */
  | { readonly kind: "dormant"; readonly wakeAtMs: number }

export const serialise = (intent: Intent): string => JSON.stringify(intent)

export const write = (dir: string, intent: Intent, trustedRoots?: readonly string[]): boolean => {
  if (!isTrustedStateDir(dir, trustedRoots)) return false
  try {
    Directory.ensureSync(dir)
    const target = path.join(dir, "exit-intent.json")
    const temporary = `${target}.tmp`
    writeFileSync(temporary, serialise(intent))
    renameSync(temporary, target)
    return true
  } catch {
    return false
  }
}

export const settle = (
  intent: Intent,
  unsupervised = 0,
  env: Record<string, string | undefined> = process.env,
  trustedRoots?: readonly string[],
): number => {
  const dir = stateDir(env, trustedRoots)
  if (dir === undefined) return unsupervised
  return write(dir, intent, trustedRoots) ? EXIT_CODE : unsupervised
}
