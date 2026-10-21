export * as QualityProvision from "./quality-provision"


import type { Commands } from "./quality"

export const NUDGE =
  "Quality mode is enabled for this project, but no quality commands are provisioned — the gates are inert. " +
  "Call the quality_provision tool now: it scans the project's manifests for check/typecheck/test/lint commands, " +
  "verifies each candidate actually runs, and saves quality.commands to the instance settings " +
  "(active for future sessions). If the scan finds nothing, re-call it passing explicit commands. Then continue your task."

export type ShellFamily = "posix" | "cmd"

export interface ScanInput {
  readonly files: readonly string[]
  readonly read: (name: string) => string | undefined
  readonly shell?: ShellFamily
}

export interface Proposal {
  readonly commands: Commands
  readonly evidence: string[]
}

export const FILE_RENDERED_SLOTS: readonly (keyof Commands)[] = ["syntax", "check"]

export function overrideProblem(overrides: Partial<Record<keyof Commands, string | undefined>>): string | undefined {
  for (const slot of FILE_RENDERED_SLOTS) {
    const value = overrides[slot]
    if (value && !value.includes("{file}"))
      return (
        `\`${slot}\` runs PER WRITTEN FILE, so its command must say where the file goes: put \`{file}\` ` +
        `where the path belongs (for example \`ruff check {file}\`). \`${value}\` has no placeholder. ` +
        `If it is a whole-project verifier, pass it as \`typecheck\`, \`test\` or \`lint\` instead — those are ` +
        `never rendered with a file. Nothing was verified or saved.`
      )
  }
  return undefined
}

export interface StaleFileRenderedClaim {
  readonly command: string
  readonly to: readonly (keyof Commands)[]
  readonly why: string
}

export const STALE_FILE_RENDERED_CLAIMS: readonly StaleFileRenderedClaim[] = [
  {
    command: "cargo check --quiet",
    to: ["typecheck"],
    why: "cargo takes no file path, so appending one makes it exit 1 with `unexpected argument`",
  },
  {
    command: "go vet ./...",
    to: ["typecheck"],
    why: "`./...` already names the whole module, so appending a file is a contradictory second target",
  },
  {
    command: "make check",
    to: ["test"],
    why: "make reads the appended path as a TARGET NAME, so it fails with `No rule to make target`",
  },
  ...(["npm", "bun", "pnpm", "yarn"] as const).map((pm) => ({
    command: `${pm} run check`,
    to: ["lint", "typecheck"] as const,
    why: "an aggregate project script has its own target list, so the appended path is a stray extra argument",
  })),
]

export interface CommandRepair {
  readonly slot: keyof Commands
  readonly command: string
  readonly action: "moved" | "dropped"
  readonly to?: keyof Commands
  readonly note: string
}

export interface CommandMigration {
  readonly commands: Commands
  readonly repairs: readonly CommandRepair[]
}

const normalize = (command: string) => command.trim().replace(/\s+/g, " ")

export function migrateCommands(commands: Commands): CommandMigration {
  const next: { -readonly [K in keyof Commands]: Commands[K] } = { ...commands }
  const repairs: CommandRepair[] = []
  const occupied = (slot: keyof Commands) => {
    const value = next[slot]
    return value !== undefined && value.trim() !== ""
  }

  for (const slot of FILE_RENDERED_SLOTS) {
    const stored = next[slot]
    if (!stored) continue
    const claim = STALE_FILE_RENDERED_CLAIMS.find((entry) => entry.command === normalize(stored))
    if (!claim) continue
    const head =
      `Quality: your ${slot} command ${JSON.stringify(stored)} checks the WHOLE project, but the ` +
      `${slot} step runs once per file you write and appends that file's path — ` +
      `${claim.why}. It was reporting a failure on every write that nothing could fix.`

    const duplicate = claim.to.find(
      (target) => next[target] !== undefined && normalize(next[target]) === normalize(stored),
    )
    if (duplicate !== undefined) {
      delete next[slot]
      repairs.push({
        slot,
        command: stored,
        action: "dropped",
        to: duplicate,
        note: `${head} It was removed as a duplicate — your ${duplicate} command already runs exactly that.`,
      })
      continue
    }

    const free = claim.to.find((target) => !occupied(target))
    if (free !== undefined) {
      delete next[slot]
      next[free] = stored
      repairs.push({
        slot,
        command: stored,
        action: "moved",
        to: free,
        note: `${head} It has been MOVED to your ${free} command, where it runs as intended.`,
      })
      continue
    }

    const taken = claim.to[0]
    delete next[slot]
    repairs.push({
      slot,
      command: stored,
      action: "dropped",
      to: taken,
      note:
        `${head} It was removed, because your ${taken} command is already set to ` +
        `${JSON.stringify(next[taken] ?? "")}. Nothing else changed — re-add it in Officer Settings → Quality if you want it back.`,
    })
  }

  return { commands: next, repairs }
}

export interface RuleContext {
  readonly shell: ShellFamily
  readonly has: (name: string) => boolean
  readonly read: (name: string) => string | undefined
  readonly claimed: (key: keyof Commands) => boolean
  readonly claim: (key: keyof Commands, command: string, why: string) => void
}

export interface ManifestRule {
  readonly id: string
  readonly triggers: readonly string[]
  readonly aliases?: readonly string[]
  readonly reads?: readonly string[]
  readonly propose: (context: RuleContext) => void
}

interface PackageJson {
  readonly scripts?: Record<string, string>
  readonly devDependencies?: Record<string, string>
  readonly dependencies?: Record<string, string>
}

function packageManager(has: (name: string) => boolean): string {
  if (has("bun.lock") || has("bun.lockb")) return "bun"
  if (has("pnpm-lock.yaml")) return "pnpm"
  if (has("yarn.lock")) return "yarn"
  return "npm"
}

const NPM_PLACEHOLDER_TEST = /echo .Error: no test specified./

function wrapper(context: RuleContext, posix: string, cmd: string, bare: string): string {
  if (context.shell === "cmd") return context.has(cmd) ? cmd : bare
  return context.has(posix) ? `./${posix}` : bare
}

export const MANIFESTS: readonly ManifestRule[] = [
  {
    id: "node",
    triggers: ["package.json"],
    reads: ["package.json"],
    propose: (context) => {
      const parsed = ((): PackageJson | undefined => {
        try {
          return JSON.parse(context.read("package.json") ?? "") as PackageJson
        } catch {
          return undefined
        }
      })()
      if (!parsed) return
      const pm = packageManager(context.has)
      const runner = pm === "bun" ? "bunx" : "npx"
      const scripts = parsed.scripts ?? {}
      const deps = { ...parsed.dependencies, ...parsed.devDependencies }
      if (scripts.typecheck) context.claim("typecheck", `${pm} run typecheck`, "package.json scripts.typecheck")
      else if (deps.typescript && (context.has("tsconfig.json") || scripts.build?.includes("tsc")))
        context.claim("typecheck", `${runner} tsc --noEmit`, "typescript + tsconfig.json")
      if (scripts.test && !NPM_PLACEHOLDER_TEST.test(scripts.test))
        context.claim("test", `${pm} run test`, "package.json scripts.test")
      if (scripts.lint) context.claim("lint", `${pm} run lint`, "package.json scripts.lint")
      if (scripts.check) {
        if (!context.claimed("lint"))
          context.claim("lint", `${pm} run check`, "package.json scripts.check (whole-project aggregate)")
        else if (!context.claimed("typecheck"))
          context.claim("typecheck", `${pm} run check`, "package.json scripts.check (whole-project aggregate)")
      }
    },
  },
  {
    id: "cargo",
    triggers: ["Cargo.toml"],
    propose: (context) => {
      context.claim("typecheck", "cargo check --quiet", "Cargo.toml")
      context.claim("test", "cargo test --quiet", "Cargo.toml")
      context.claim("lint", "cargo clippy --quiet -- -D warnings", "Cargo.toml (clippy)")
    },
  },
  {
    id: "go",
    triggers: ["go.mod"],
    propose: (context) => {
      context.claim("typecheck", "go vet ./...", "go.mod")
      context.claim("test", "go test ./...", "go.mod")
      if (
        context.has(".golangci.yml") ||
        context.has(".golangci.yaml") ||
        context.has(".golangci.toml") ||
        context.has(".golangci.json")
      )
        context.claim("lint", "golangci-lint run", "go.mod + .golangci config")
    },
  },
  {
    id: "python",
    triggers: ["pyproject.toml", "requirements.txt", "setup.py"],
    reads: ["pyproject.toml", "requirements.txt"],
    propose: (context) => {
      const declared = `${context.read("pyproject.toml") ?? ""}\n${context.read("requirements.txt") ?? ""}`
      if (/\bruff\b/.test(declared)) context.claim("lint", "ruff check .", "ruff configured")
      if (/\bpytest\b/.test(declared) || context.has("tests"))
        context.claim("test", "python -m pytest -q", "pytest configured / tests dir")
      if (/\bmypy\b/.test(declared)) context.claim("typecheck", "python -m mypy .", "mypy configured")
    },
  },
  {
    id: "make",
    triggers: ["Makefile"],
    aliases: ["GNUmakefile", "makefile"],
    reads: ["GNUmakefile", "makefile", "Makefile"],
    propose: (context) => {
      const name = ["GNUmakefile", "makefile", "Makefile"].find((file) => context.has(file))
      const makefile = (name && context.read(name)) || ""
      const target = (rule: string) => new RegExp(`^${rule}\\s*:`, "m").test(makefile)
      if (target("test")) context.claim("test", "make test", "Makefile target")
      if (target("lint")) context.claim("lint", "make lint", "Makefile target")
      if (target("check")) context.claim("test", "make check", "Makefile check target (runs the suite)")
    },
  },
  {
    id: "cmake",
    triggers: ["CMakeLists.txt"],
    reads: ["CMakeLists.txt"],
    propose: (context) => {
      const configure = "cmake -S . -B build"
      context.claim("typecheck", `${configure} && cmake --build build`, "CMakeLists.txt (configure + build)")
      const lists = context.read("CMakeLists.txt") ?? ""
      if (/\benable_testing\s*\(|\badd_test\s*\(/.test(lists))
        context.claim(
          "test",
          `${configure} && cmake --build build && ctest --test-dir build --output-on-failure`,
          "CMakeLists.txt (enable_testing/add_test → ctest)",
        )
    },
  },
  {
    id: "gradle",
    triggers: ["build.gradle"],
    aliases: ["build.gradle.kts", "settings.gradle", "settings.gradle.kts"],
    propose: (context) => {
      const gradle = wrapper(context, "gradlew", "gradlew.bat", "gradle")
      context.claim("test", `${gradle} test`, "build.gradle (Gradle test task)")
      context.claim("lint", `${gradle} check -x test`, "build.gradle (Gradle check, tests excluded)")
    },
  },
  {
    id: "maven",
    triggers: ["pom.xml"],
    propose: (context) => {
      const mvn = wrapper(context, "mvnw", "mvnw.cmd", "mvn")
      context.claim("typecheck", `${mvn} -q compile`, "pom.xml (Maven compile)")
      context.claim("test", `${mvn} -q test`, "pom.xml (Maven test)")
    },
  },
  {
    id: "dotnet",
    triggers: ["*.sln", "*.csproj"],
    aliases: ["*.fsproj", "*.vbproj"],
    propose: (context) => {
      context.claim("typecheck", "dotnet build --nologo", "*.sln/*.csproj (dotnet build)")
      context.claim("test", "dotnet test --nologo", "*.sln/*.csproj (dotnet test)")
      if (context.has(".editorconfig"))
        context.claim("lint", "dotnet format --verify-no-changes", "*.csproj + .editorconfig")
    },
  },
  {
    id: "ruby",
    triggers: ["Gemfile"],
    reads: ["Gemfile"],
    propose: (context) => {
      const gemfile = context.read("Gemfile") ?? ""
      if (/\brspec\b/.test(gemfile) || context.has("spec"))
        context.claim("test", "bundle exec rspec", "Gemfile rspec / spec dir")
      if (/\brubocop\b/.test(gemfile)) context.claim("lint", "bundle exec rubocop", "Gemfile rubocop")
    },
  },
]

const unique = (names: readonly string[]): readonly string[] => [...new Set(names)]

export const MANIFEST_TRIGGERS: readonly string[] = unique(MANIFESTS.flatMap((rule) => rule.triggers))

export const MANIFEST_READS: readonly string[] = unique(MANIFESTS.flatMap((rule) => rule.reads ?? []))

export function scan(input: ScanInput): Proposal {
  const files = new Set(input.files)
  const has = (name: string) =>
    name.startsWith("*.") ? [...files].some((file) => file.endsWith(name.slice(1))) : files.has(name)
  const commands: { -readonly [K in keyof Commands]: Commands[K] } = {}
  const evidence: string[] = []
  const shell = input.shell ?? "posix"

  for (const rule of MANIFESTS) {
    const own = [...rule.triggers, ...(rule.aliases ?? [])]
    if (!own.some(has)) continue
    const declared = new Set(rule.reads ?? [])
    rule.propose({
      shell,
      has,
      read: (name) => (declared.has(name) ? input.read(name) : undefined),
      claimed: (key) => Boolean(commands[key]),
      claim: (key, command, why) => {
        if (commands[key]) return
        commands[key] = command
        evidence.push(`${key}: ${command}  (${why})`)
      },
    })
  }

  return { commands, evidence }
}

export function verifiableCommand(command: string): string {
  return command
    .replaceAll("{file}", " ")
    .replace(/\s{2,}/g, " ")
    .trim()
}

export interface Verification {
  readonly command: string
  readonly verdict: "ran" | "missing" | "timeout"
  readonly exit?: number
}

const MISSING_PATTERNS = [
  /command not found/i,
  /not recognized as an internal or external command/i,
  /No such file or directory/i,
  /ENOENT/,
  /is not recognized/i,
  /CommandNotFoundException/i,
]

export function classifyRun(input: {
  readonly exit?: number
  readonly output: string
  readonly timedOut?: boolean
}): Verification["verdict"] {
  if (input.timedOut) return "timeout"
  if (input.exit === 127 || input.exit === 9009) return "missing"
  if (input.exit !== 0 && MISSING_PATTERNS.some((pattern) => pattern.test(input.output))) return "missing"
  return "ran"
}

