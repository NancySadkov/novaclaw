import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { cliIt } from "../../lib/cli-process"
import { normalizeForSnapshot, PATH_SEP } from "../../lib/snapshot"

function normalize(text: string): string {
  return normalizeForSnapshot(text, {
    pathReplacements: [
      [new RegExp(`<TMPDIR>${PATH_SEP}oc-cli-[A-Za-z0-9]+`, "g"), "<HOME>"],
      [/\s+\[string\] \[default: "<HOME>"\]/g, ' [string] [default: "<HOME>"]'],
    ],
  })
}

const TOP_LEVEL = [
  "mcp",
  "run",
  "debug",
  "providers", // aliased to `auth`
  "agent",
  "serve",
  "web",
  "models",
  "export",
  "db",
] as const

const SUBCOMMANDS = [
  ["mcp", "list"],
  ["mcp", "debug"],
  ["providers", "list"],
  ["agent", "list"],
  ["db", "path"],
] as const

const SNAPSHOT_ENV = { COLUMNS: "120" }

describe("novaclaw CLI help-text snapshots", () => {
  cliIt.live(
    "every documented command emits stable help text",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const topLevel = yield* novaclaw.spawn(["--help"], { env: SNAPSHOT_ENV })
        expect(topLevel.exitCode).toBe(0)
        expect(topLevel.stderr.endsWith("\n")).toBe(true)
        expect(topLevel.stderr).not.toContain("--mini")
        expect(topLevel.stderr).not.toContain("--thinking")
        expect(topLevel.stderr).not.toContain("--variant")
        expect(topLevel.stderr).not.toContain("--demo")

        const argvs: Array<readonly string[]> = [...TOP_LEVEL.map((c) => [c] as const), ...SUBCOMMANDS]

        const [failures, results] = yield* Effect.partition(
          argvs,
          (argv) =>
            Effect.gen(function* () {
              const result = yield* novaclaw.spawn([...argv, "--help"], { env: SNAPSHOT_ENV })
              if (result.exitCode !== 0) {
                return yield* Effect.fail(`novaclaw ${argv.join(" ")}: exit ${result.exitCode}`)
              }
              return { argv, result }
            }),
          { concurrency: 8 },
        )

        for (const { argv, result } of results) {
          expect(normalize(result.stderr)).toMatchSnapshot(`novaclaw ${argv.join(" ")} --help`)
        }
        if (failures.length > 0) {
          throw new Error(`Help text failed for:\n  ${failures.join("\n  ")}`)
        }
      }),
    180_000,
  )
})
