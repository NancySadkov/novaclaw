export * as Xdg from "./xdg"

import path from "path"

export interface Env {
  readonly NOVACLAW_TEST_HOME?: string | undefined
  readonly USERPROFILE?: string | undefined
  readonly HOMEDRIVE?: string | undefined
  readonly HOMEPATH?: string | undefined
  readonly HOME?: string | undefined
  readonly [key: string]: string | undefined
}

const firstNonEmpty = (...values: Array<string | undefined>) =>
  values.find((v) => v !== undefined && v.trim() !== "" && v.trim() !== "undefined")

export const resolveHome = (env: Env, osHomedir: string | undefined): string | undefined =>
  firstNonEmpty(
    env.NOVACLAW_TEST_HOME,
    osHomedir,
    env.USERPROFILE,
    env.HOMEDRIVE && env.HOMEPATH ? path.join(env.HOMEDRIVE, env.HOMEPATH) : undefined,
    env.HOME,
  )

export const baseDir = (
  env: Env,
  osHomedir: string | undefined,
  envVar: string,
  ...fallback: string[]
): string | undefined => {
  const fromEnv = firstNonEmpty(env[envVar])
  if (fromEnv) return fromEnv
  const home = resolveHome(env, osHomedir)
  return home === undefined ? undefined : path.join(home, ...fallback)
}

export const isSuspect = (value: string): boolean =>
  value.trim() === "" || !path.isAbsolute(value) || value.split(/[\\/]/).includes("undefined")

export const homeOverride = (argv: readonly string[], env: Env): string | undefined => {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === "--home") {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("-") && next.trim() !== "") return next
      continue
    }
    const eq = /^--home=(.*)$/.exec(arg)
    if (eq?.[1] !== undefined && eq[1].trim() !== "") return eq[1]
  }
  return firstNonEmpty(env.NOVACLAW_HOME)
}

export interface Dirs {
  readonly data: string
  readonly cache: string
  readonly config: string
  readonly state: string
  readonly explicitHome?: string
}

export const baseDirs = (
  argv: readonly string[],
  env: Env,
  osHomedir: string | undefined,
  app: string,
): Dirs | undefined => {
  const explicit = homeOverride(argv, env)
  if (explicit !== undefined) {
    const root = path.resolve(explicit)
    return {
      data: path.join(root, "data"),
      cache: path.join(root, "cache"),
      config: path.join(root, "config"),
      state: path.join(root, "state"),
      explicitHome: root,
    }
  }
  const home = resolveHome(env, osHomedir)
  if (home === undefined) return undefined
  const root = path.join(home, ".local", "share", app)
  return {
    data: root,
    cache: path.join(root, "cache"),
    config: path.join(root, "config"),
    state: path.join(root, "state"),
  }
}
