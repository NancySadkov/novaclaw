import { readdirSync } from "node:fs"
import { join } from "node:path"
import { scan, testFiles } from "./package-escape"


export const PROMOTED_NOVACLAW_SUBDIRS = ["server", "v2", "config", "tool", "control-plane", "fixture"] as const

export const PROMOTED_NOVACLAW_TEST_FILES = [
  "test/cli/providers-login.test.ts",
  "test/cli/help/help-snapshots.test.ts",
] as const

export const SOLO_NOVACLAW_TEST_FILES = [
  "test/cli/lazy-command.test.ts",
  "test/cli/run/run-process.test.ts",
  "test/mcp/config-reload.test.ts",
] as const

export function novaclawSubUnits(
  dir: string,
  promoted: ReadonlySet<string>,
  promotedFiles: ReadonlySet<string> = new Set(),
): { unit: string; args: string[] }[] {
  const paths: string[] = []
  const ignored = new Set([".git", "node_modules", "build", "dist", "out", ".ts-dist"])
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true })) {
      const next = relative === "" ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (relative === "test" && promoted.has(entry.name)) continue
        if (!ignored.has(entry.name)) walk(next)
      } else if (/\.test\.tsx?$/.test(entry.name) && !promotedFiles.has(next.replaceAll("\\", "/"))) {
        paths.push(next.replaceAll("\\", "/"))
      }
    }
  }
  walk("")
  const solo = SOLO_NOVACLAW_TEST_FILES.filter((file) => paths.includes(file))
  const bulk = paths.filter((file) => !solo.includes(file as (typeof SOLO_NOVACLAW_TEST_FILES)[number]))
  return [
    ...(bulk.length > 0 ? [{ unit: "test/*", args: bulk }] : []),
    ...solo.map((file) => ({ unit: file, args: [file] })),
  ]
}

const PROMOTED_WALLCLOCK_MS: Partial<Record<(typeof PROMOTED_NOVACLAW_SUBDIRS)[number], number>> = {
  server: 900_000,
}

const VALUE_FLAGS: ReadonlySet<string> = new Set(["--preload", "--timeout"])

export function scanRoots(unit: Pick<Pkg, "name" | "dir" | "args">): string[] {
  const roots: string[] = []
  for (let index = 0; index < unit.args.length; index++) {
    const arg = unit.args[index]!
    if (arg.startsWith("-")) {
      if (VALUE_FLAGS.has(arg)) index++
      continue
    }
    roots.push(arg.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, ""))
  }
  return roots.length === 0 ? [""] : roots
}

export type Pkg = {
  name: string
  dir: string
  args: string[]
  fullOnly?: boolean
  perSubdir?: boolean
  wallclockMs?: number
  memCapMb?: number
  subdirWallclockMs?: Readonly<Record<string, number>>
  timeoutMs?: number
  everySlice?: boolean
  exclude?: readonly string[]
}

export const PACKAGES: Pkg[] = [
  { name: "script", dir: "script", args: [] },
  { name: "script-lib", dir: "packages/script", args: [] },
  { name: "schema", dir: "packages/schema", args: [] },
  { name: "protocol", dir: "packages/protocol", args: [] },
  { name: "effect-drizzle-sqlite", dir: "packages/effect-drizzle-sqlite", args: [] },
  { name: "http-recorder", dir: "packages/http-recorder", args: [] },
  { name: "llm", dir: "packages/llm", args: [] },
  { name: "host", dir: "packages/host", args: ["src"] },
  { name: "sdk-js", dir: "packages/sdk/js", args: [] },
  { name: "session-ui", dir: "packages/session-ui", args: ["src"] },
  { name: "ui", dir: "packages/ui", args: ["src"] },
  { name: "core", dir: "packages/core", args: [], wallclockMs: 1_200_000 },
  { name: "app:unit", dir: "packages/app", args: ["--preload", "./happydom.ts", "./src"] },
  {
    name: "app:browser",
    dir: "packages/app",
    args: ["--conditions=browser", "--preload", "./happydom.ts", "--preload", "./solid-preload.ts", "./test-browser"],
  },
  { name: "desktop", dir: "packages/desktop", args: ["src", "electron-builder.config.test.ts", "scripts"] },
  { name: "server", dir: "packages/server", args: ["src"] },
  ...PROMOTED_NOVACLAW_SUBDIRS.map((sub) => ({
    name: `novaclaw:${sub}`,
    dir: "packages/novaclaw",
    args: [`test/${sub}/`],
    ...(PROMOTED_WALLCLOCK_MS[sub] === undefined ? {} : { wallclockMs: PROMOTED_WALLCLOCK_MS[sub] }),
  })),
  {
    name: "novaclaw:cli-contract",
    dir: "packages/novaclaw",
    args: [...PROMOTED_NOVACLAW_TEST_FILES],
  },
  {
    name: "novaclaw",
    dir: "packages/novaclaw",
    args: [],
    fullOnly: true,
    perSubdir: true,
    subdirWallclockMs: {
      "test/*": 900_000,
      "test/cli/run/run-process.test.ts": 420_000,
    },
  },
]

export const NOT_GUARDS: Readonly<Record<string, string>> = {
  "packages/novaclaw/test/server/httpapi-listen.test.ts": "boots HTTP servers (16 s alone); its one outside read is script/test.ts",
  "packages/desktop/scripts/build-graphs.test.ts": "compiles an executable into tmp/; reads nothing outside its package",
  "script/lib/build-memory.test.ts": "allocates inside a native job with scratch in tmp/; reads nothing outside its package",
}

export const GUARD_SHARDS: Readonly<Record<string, number>> = { "packages/core": 4, "packages/novaclaw": 2 }

const GUARD_WALLCLOCK_MS = 120_000

const TEST_FILE = /\.test\.tsx?$/

export function guardTests(repoRoot: string, units: readonly Pkg[] = PACKAGES): string[] {
  const dirs = [...new Set(units.map((unit) => unit.dir))]
  return [...scan(repoRoot, dirs).keys()].filter((file) => NOT_GUARDS[file] === undefined)
}

const flagArgs = (args: readonly string[]) => {
  const flags: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!arg.startsWith("-")) continue
    flags.push(arg)
    if (VALUE_FLAGS.has(arg) && args[index + 1] !== undefined) flags.push(args[++index]!)
  }
  return flags
}

const homeOf = (units: readonly Pkg[], file: string) =>
  units.find((unit) => {
    if (!file.startsWith(`${unit.dir}/`)) return false
    const relative = file.slice(unit.dir.length + 1)
    return scanRoots(unit).some((root) => root === "" || relative === root || relative.startsWith(`${root}/`))
  })

export function withGuards(units: readonly Pkg[], guards: readonly string[], repoRoot: string): Pkg[] {
  const guarded = new Set(guards)
  const groups = new Map<string, { home: Pkg; files: string[] }>()
  for (const file of [...guarded].sort()) {
    const home = homeOf(units, file)
    if (home === undefined) continue
    const key = `${home.dir}\0${flagArgs(home.args).join("\0")}`
    const group = groups.get(key) ?? { home, files: [] }
    group.files.push(file.slice(home.dir.length + 1))
    groups.set(key, group)
  }
  const kept = units.flatMap((unit) => {
    const mine = [...guarded].filter((file) => homeOf(units, file) === unit).map((file) => file.slice(unit.dir.length + 1))
    if (mine.length === 0) return [unit]
    const roots = scanRoots(unit)
    const own = [
      ...testFiles(repoRoot, roots.filter((root) => !TEST_FILE.test(root)).map((root) => (root === "" ? unit.dir : `${unit.dir}/${root}`))),
      ...roots.filter((root) => TEST_FILE.test(root)).map((root) => `${unit.dir}/${root}`),
    ]
    if (own.every((file) => guarded.has(file))) return []
    return [{ ...unit, exclude: [...(unit.exclude ?? []), ...mine] }]
  })
  const names = new Map<string, number>()
  const guardUnits = [...groups.values()].flatMap(({ home, files }) => {
    const base = `guards:${home.name.split(":")[0]}`
    const seen = names.get(base) ?? 0
    names.set(base, seen + 1)
    const name = seen === 0 ? base : `guards:${home.name}`
    const shards = Math.max(1, GUARD_SHARDS[home.dir] ?? 1)
    return Array.from({ length: shards }, (_, shard) => files.filter((_, index) => index % shards === shard))
      .map((shardFiles, shard) => ({ shardFiles, shard }))
      .filter(({ shardFiles }) => shardFiles.length > 0)
      .map(({ shardFiles, shard }) => ({
        name: shards === 1 ? name : `${name} ${shard + 1}/${shards}`,
        dir: home.dir,
        args: [...flagArgs(home.args), ...shardFiles],
        everySlice: true,
        wallclockMs: GUARD_WALLCLOCK_MS,
      }))
  })
  return [...kept, ...guardUnits]
}

export function selectUnits(
  units: readonly Pkg[],
  options: { readonly only?: string; readonly full: boolean },
): { selected: Pkg[]; named: number } {
  const selected: Pkg[] = []
  let named = 0
  for (const unit of units) {
    if (unit.fullOnly && !options.full) continue
    const byName = options.only === undefined || unit.name.includes(options.only)
    if (!byName && !unit.everySlice) continue
    if (byName) named++
    selected.push(unit)
  }
  return { selected, named }
}

export const shardGroup = (name: string): string => /^(guards:\S+) \d+\/\d+$/.exec(name)?.[1] ?? name

type LedgerRow = { name: string; ok: boolean; skipped: number | undefined; testCount: number | undefined }

export function mergeShards<Row extends LedgerRow>(rows: readonly Row[]): Row[] {
  const sum = (left: number | undefined, right: number | undefined) =>
    left === undefined || right === undefined ? undefined : left + right
  const merged = new Map<string, Row>()
  for (const row of rows) {
    const key = shardGroup(row.name)
    const prior = merged.get(key)
    merged.set(
      key,
      prior === undefined
        ? { ...row, name: key }
        : { ...prior, ok: prior.ok && row.ok, skipped: sum(prior.skipped, row.skipped), testCount: sum(prior.testCount, row.testCount) },
    )
  }
  return [...merged.values()]
}
