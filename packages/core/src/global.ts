import { Directory } from "./util/directory"
import path from "path"
import os from "os"
import { Context, Effect, Layer } from "effect"
import { Flock } from "./util/flock"
import { Flag } from "./flag/flag"
import { Xdg } from "./util/xdg"
import { makeGlobalNode } from "./effect/app-node"
import { displayPath } from "./util/path"

const app = "novaclaw"

const instanceTmp = (data: string) => path.join(data, "tmp")

let cached: Xdg.Dirs | undefined

export type DirectoryStatus =
  | { readonly state: "ok" }
  /** The chosen home could not be created. Named, not fatal. */
  | { readonly state: "degraded"; readonly failures: readonly DirectoryFault[] }

export interface DirectoryFault {
  readonly directory: string
  readonly message: string
}

let status: DirectoryStatus = { state: "ok" }

export const directoriesOf = (chosen: Xdg.Dirs, tmpDir: string): readonly string[] => [
  chosen.data,
  chosen.config,
  chosen.state,
  tmpDir,
  path.join(chosen.data, "log"),
  path.join(chosen.cache, "bin"),
  path.join(chosen.data, "repos"),
]

const NULLISH_SEGMENT = /(?:^|[\\/])(?:undefined|null)(?:[\\/]|$)/

export const ensureDirectories = (directories: readonly string[]): readonly DirectoryFault[] => {
  const failures: DirectoryFault[] = []
  for (const directory of directories) {
    if (typeof directory !== "string" || directory.trim() === "" || NULLISH_SEGMENT.test(directory)) {
      failures.push({
        directory: String(directory),
        message:
          `refusing to create a directory whose path carries a stringified nullish segment — some ` +
          `variable was undefined/null and got interpolated instead of falling back. This is how ` +
          `NovaClaw once wrote six days of databases into a folder literally named "undefined" ` +
          `(AGENTS.md design principle 11).`,
      })
      continue
    }
    try {
      Directory.ensureSync(directory)
    } catch (cause) {
      failures.push({ directory, message: cause instanceof Error ? cause.message : String(cause) })
    }
  }
  return failures
}

export const directoryStatus = (): DirectoryStatus => {
  dirs()
  return status
}

const dirs = (): Xdg.Dirs => {
  if (cached) return cached

  Xdg.pinHome(process.argv, process.env)
  const found = Xdg.baseDirs(process.argv, process.env, os.homedir(), app)
  if (found === undefined || Object.values(found).some((v) => typeof v === "string" && Xdg.isSuspect(v))) {
    throw new Error("NovaClaw could not determine a usable instance home. Pass --home <dir> to select one.")
  }
  const chosen = found

  const failures = ensureDirectories(directoriesOf(chosen, instanceTmp(chosen.data)))
  if (failures.length > 0) {
    status = { state: "degraded", failures }
  }

  if (status.state === "degraded") {
    console.error(
      `[novaclaw] WARNING: NovaClaw could not create these directories under its selected home: ` +
        `${status.failures.map((fault) => `${displayPath(fault.directory)}: ${fault.message}`).join("; ")}. ` +
        `The instance is starting anyway; features that need those directories will fail and say so. ` +
        `Pass --home <dir> (or set NOVACLAW_HOME) to choose where they live.`,
    )
  }

  cached = chosen
  Flock.setGlobal({ state: chosen.state })

  return cached
}

const paths = {
  get home() {
    return process.env.NOVACLAW_TEST_HOME ?? os.homedir()
  },
  get data() {
    return dirs().data
  },
  get bin() {
    return path.join(dirs().cache, "bin")
  },
  get log() {
    return path.join(dirs().data, "log")
  },
  get repos() {
    return path.join(dirs().data, "repos")
  },
  get cache() {
    return dirs().cache
  },
  get config() {
    return dirs().config
  },
  get state() {
    return dirs().state
  },
  get tmp() {
    return instanceTmp(dirs().data)
  },
  get explicitHome() {
    return dirs().explicitHome
  },
}

export const Path = paths

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Global") {}

export interface Interface {
  readonly home: string
  readonly data: string
  readonly cache: string
  readonly config: string
  readonly state: string
  readonly tmp: string
  readonly bin: string
  readonly log: string
  readonly repos: string
}

export function make(input: Partial<Interface> = {}): Interface {
  return {
    home: Path.home,
    data: Path.data,
    cache: Path.cache,
    config: Flag.NOVACLAW_CONFIG_DIR ?? Path.config,
    state: Path.state,
    tmp: Path.tmp,
    bin: Path.bin,
    log: Path.log,
    repos: Path.repos,
    ...input,
  }
}

export const layer = Layer.effect(
  Service,
  Effect.sync(() => Service.of(make())),
)

export const defaultLayer = layer
export const node = makeGlobalNode({ service: Service, layer: layer, deps: [] })

export const layerWith = (input: Partial<Interface>) =>
  Layer.effect(
    Service,
    Effect.sync(() => Service.of(make(input))),
  )

export * as Global from "./global"
