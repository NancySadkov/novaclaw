import { Config } from "effect"
import { ServerLaunchCredential } from "../server-launch-credential"

function env(name: string): string | undefined {
  return process.env[name]
}

function boolFlag(name: string) {
  return Config.boolean(name).pipe(Config.withDefault(false))
}

export function truthy(key: string) {
  const value = env(key)?.toLowerCase()
  return value === "true" || value === "1"
}

export function truthyUnlessDisabled(key: string) {
  const value = env(key)?.toLowerCase()
  return !(value === "false" || value === "0" || value === "off")
}

const fff = env("NOVACLAW_DISABLE_FFF")

function enabledByExperimental(key: string) {
  return env(key) === undefined ? truthy("NOVACLAW_EXPERIMENTAL") : truthy(key)
}

export const Flag = {
  NOVACLAW_AUTO_HEAP_SNAPSHOT: truthy("NOVACLAW_AUTO_HEAP_SNAPSHOT"),
  get NOVACLAW_PORTABLE_GIT_PATH() {
    return env("NOVACLAW_PORTABLE_GIT_PATH")
  },
  get NOVACLAW_W64DEVKIT_PATH() {
    return env("NOVACLAW_W64DEVKIT_PATH")
  },
  get NOVACLAW_IMAGEMAGICK_PATH() {
    return env("NOVACLAW_IMAGEMAGICK_PATH")
  },
  NOVACLAW_CONFIG_CONTENT: env("NOVACLAW_CONFIG_CONTENT"),
  NOVACLAW_DISABLE_MODELS_FETCH: truthy("NOVACLAW_DISABLE_MODELS_FETCH"),
  NOVACLAW_COMPACTION_BUDGET: env("NOVACLAW_COMPACTION_BUDGET"),
  NOVACLAW_INSTALL_PLUGIN_TYPES: truthy("NOVACLAW_INSTALL_PLUGIN_TYPES"),
  NOVACLAW_NO_OPEN: truthy("NOVACLAW_NO_OPEN"),
  get NOVACLAW_SERVER_PASSWORD() {
    return ServerLaunchCredential.get().password
  },
  set NOVACLAW_SERVER_PASSWORD(value: string | undefined) {
    ServerLaunchCredential.set({ password: value ?? "" })
  },
  get NOVACLAW_SERVER_USERNAME() {
    return ServerLaunchCredential.get().username
  },
  set NOVACLAW_SERVER_USERNAME(value: string | undefined) {
    ServerLaunchCredential.set({ username: value ?? "" })
  },
  NOVACLAW_DISABLE_FFF: fff === undefined ? process.platform === "win32" : truthy("NOVACLAW_DISABLE_FFF"),

  NOVACLAW_EXPERIMENTAL_FILEWATCHER: boolFlag("NOVACLAW_EXPERIMENTAL_FILEWATCHER"),
  NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER: boolFlag("NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER"),
  NOVACLAW_MODELS_URL: env("NOVACLAW_MODELS_URL"),
  NOVACLAW_MODELS_PATH: env("NOVACLAW_MODELS_PATH"),
  NOVACLAW_DB: env("NOVACLAW_DB"),

  NOVACLAW_WORKSPACE_ID: env("NOVACLAW_WORKSPACE_ID"),

  get NOVACLAW_DISABLE_PROJECT_CONFIG() {
    return truthy("NOVACLAW_DISABLE_PROJECT_CONFIG")
  },
  get NOVACLAW_CONFIG_DIR() {
    return env("NOVACLAW_CONFIG_DIR")
  },
  get NOVACLAW_PURE() {
    return truthy("NOVACLAW_PURE")
  },
  get NOVACLAW_PERMISSION() {
    return env("NOVACLAW_PERMISSION")
  },
  get NOVACLAW_CLIENT() {
    return env("NOVACLAW_CLIENT") ?? "cli"
  },
}
