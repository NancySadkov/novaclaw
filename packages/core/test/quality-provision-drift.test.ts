import { describe, expect, test } from "bun:test"
import { QualityProvision } from "../src/session/runner/quality-provision"
import { description, manifestsToRead } from "../src/tool/quality-provision"


const EXTENSIONS = [
  "json",
  "jsonc",
  "toml",
  "txt",
  "mod",
  "sum",
  "py",
  "cfg",
  "ini",
  "lock",
  "yaml",
  "yml",
  "gradle",
  "kts",
  "xml",
  "sln",
  "csproj",
  "fsproj",
  "vbproj",
  "rb",
  "gemspec",
  "cabal",
  "cmake",
  "mk",
  "nimble",
  "zig",
  "sbt",
  "mix",
  "exs",
  "nix",
  "bzl",
]

const BARE = ["GNUmakefile", "Makefile", "makefile", "Gemfile", "Rakefile", "Podfile", "Cartfile", "Dockerfile"]

const manifestTokens = (prose: string): string[] => {
  const pattern = new RegExp(
    [
      String.raw`(?<![\w.])(?:\*|[A-Za-z][\w+-]*)(?:\.[\w+-]+)*\.(?:${EXTENSIONS.join("|")})\b`,
      String.raw`\b(?:${BARE.join("|")})\b`,
    ].join("|"),
    "g",
  )
  return [...new Set(prose.match(pattern) ?? [])].sort()
}

const sorted = (names: readonly string[]) => [...new Set(names)].sort()

describe("QE-A: the tool description and the manifest table cannot drift", () => {
  test("the extractor finds manifest names in prose, and does not invent them", () => {
    expect(manifestTokens("we scan package.json, Cargo.toml, *.csproj and the Makefile")).toEqual([
      "*.csproj",
      "Cargo.toml",
      "Makefile",
      "package.json",
    ])
    expect(manifestTokens("build.gradle.kts and CMakeLists.txt and go.mod")).toEqual([
      "CMakeLists.txt",
      "build.gradle.kts",
      "go.mod",
    ])
    expect(manifestTokens("verify each candidate for typecheck/test/lint and save to Officer Settings → Quality")).toEqual([])
  })

  test("the description names EXACTLY the table's advertised triggers", () => {
    expect(manifestTokens(description)).toEqual(sorted(QualityProvision.MANIFEST_TRIGGERS))
  })

  test("the description is not empty of manifests — the check has something to check", () => {
    expect(manifestTokens(description).length).toBeGreaterThanOrEqual(10)
  })
})

describe("QE-A: the table is coherent", () => {
  test("rule ids are unique and every rule advertises at least one trigger", () => {
    const ids = QualityProvision.MANIFESTS.map((rule) => rule.id)
    expect(sorted(ids)).toEqual(ids.slice().sort())
    expect(new Set(ids).size).toBe(ids.length)
    for (const rule of QualityProvision.MANIFESTS)
      expect(rule.triggers.length, `${rule.id} advertises nothing`).toBeGreaterThan(0)
  })

  test("no manifest name belongs to two rules", () => {
    const owner = new Map<string, string>()
    for (const rule of QualityProvision.MANIFESTS)
      for (const name of [...rule.triggers, ...(rule.aliases ?? [])]) {
        expect(owner.get(name), `${name} is claimed by both ${owner.get(name)} and ${rule.id}`).toBeUndefined()
        owner.set(name, rule.id)
      }
  })

  test("`reads` are concrete names this rule can actually be triggered by", () => {
    for (const rule of QualityProvision.MANIFESTS) {
      const own = new Set([...rule.triggers, ...(rule.aliases ?? [])])
      for (const name of rule.reads ?? []) {
        expect(name.includes("*"), `${rule.id} declares a glob (${name}) as readable`).toBe(false)
        expect(own.has(name), `${rule.id} reads ${name} but is not triggered by it`).toBe(true)
      }
    }
  })

  test("MANIFEST_READS is the union of the table's declarations, and the TOOL loads exactly it", () => {
    const declared = sorted(QualityProvision.MANIFESTS.flatMap((rule) => rule.reads ?? []))
    expect(sorted(QualityProvision.MANIFEST_READS)).toEqual(declared)
    expect(sorted(manifestsToRead(QualityProvision.MANIFEST_READS))).toEqual(declared)
    expect(manifestsToRead(["README.md", "src", "Cargo.toml", "go.mod"])).toEqual([])
  })
})

describe("QE-A: the scan never claims a slot the runner renders a FILE into", () => {
  const projectFor = (rule: QualityProvision.ManifestRule) =>
    [...rule.triggers, ...(rule.aliases ?? [])].map((name) => (name.startsWith("*.") ? `Probe${name.slice(1)}` : name))

  const CONTENT: Record<string, string> = {
    "package.json": JSON.stringify({
      scripts: { test: "vitest", lint: "eslint .", typecheck: "tsc -b", check: "biome check ." },
      devDependencies: { typescript: "^5" },
    }),
    "pyproject.toml": "[tool.ruff]\n[tool.pytest.ini_options]\n[tool.mypy]\n",
    "requirements.txt": "ruff\npytest\nmypy\n",
    Makefile: "test:\n\t./t\nlint:\n\t./l\ncheck:\n\t./c\n",
    makefile: "test:\n\t./t\n",
    GNUmakefile: "test:\n\t./t\n",
    "CMakeLists.txt": "project(demo)\nenable_testing()\nadd_test(NAME t COMMAND t)\n",
    Gemfile: "gem 'rspec'\ngem 'rubocop'\n",
  }

  const throughTheTool = (entries: readonly string[], shell: "posix" | "cmd" = "posix") => {
    const contents = new Map<string, string | undefined>()
    for (const manifest of manifestsToRead(entries)) contents.set(manifest, CONTENT[manifest])
    return QualityProvision.scan({ files: entries, read: (file) => contents.get(file), shell })
  }

  test("every rule proposes something through the tool's own read path", () => {
    for (const rule of QualityProvision.MANIFESTS) {
      const proposal = throughTheTool(projectFor(rule))
      expect(
        Object.keys(proposal.commands).length,
        `${rule.id} proposed nothing — did it forget to declare a file in \`reads\`?`,
      ).toBeGreaterThan(0)
    }
  })

  test("no rule claims `syntax` or `check` without a `{file}` placeholder", () => {
    const offenders: string[] = []
    for (const rule of QualityProvision.MANIFESTS)
      for (const shell of ["posix", "cmd"] as const) {
        const { commands } = throughTheTool(projectFor(rule), shell)
        for (const slot of QualityProvision.FILE_RENDERED_SLOTS) {
          const command = commands[slot]
          if (command !== undefined && !command.includes("{file}")) offenders.push(`${rule.id}.${slot} = ${command}`)
        }
      }
    expect(offenders).toEqual([])
  })

  test("…and the whole-project slots really are populated, so the check above is not vacuous", () => {
    for (const rule of QualityProvision.MANIFESTS) {
      const { commands } = throughTheTool(projectFor(rule))
      const whole = [commands.typecheck, commands.test, commands.lint].filter(Boolean)
      expect(whole.length, `${rule.id} fills no whole-project slot`).toBeGreaterThan(0)
    }
  })

  test("a `{file}` command IS allowed in those slots — the rule is about the placeholder", () => {
    expect(QualityProvision.verifiableCommand("ruff check {file}")).toBe("ruff check")
  })
})

describe("the model's per-file overrides must say where the file goes", () => {
  test("🔴 a whole-project command in a per-file slot is refused with the remedy, before anything runs", () => {
    const problem = QualityProvision.overrideProblem({ check: "cargo check --quiet --workspace" })
    expect(problem).toContain("`check` runs PER WRITTEN FILE")
    expect(problem).toContain("{file}")
    expect(problem).toContain("`typecheck`, `test` or `lint`")
    expect(QualityProvision.overrideProblem({ syntax: "python -m py_compile" })).toBeDefined()
  })
  test("a placeholder satisfies it, whole-project slots are never asked, and empty is fine", () => {
    expect(QualityProvision.overrideProblem({ check: "ruff check {file}" })).toBeUndefined()
    expect(QualityProvision.overrideProblem({ typecheck: "cargo check --quiet", test: "cargo test" })).toBeUndefined()
    expect(QualityProvision.overrideProblem({})).toBeUndefined()
    expect(QualityProvision.overrideProblem({ check: undefined })).toBeUndefined()
  })
})
