export * as QualityProvisionTool from "./quality-provision"

import { ToolFailure } from "@novaclaw/llm"
import fs from "node:fs/promises"
import path from "node:path"
import { Duration, Effect, Layer, Schema } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { makeLocationNode } from "../effect/app-node"
import { Location } from "../location"
import { AgentConfigStore } from "../agent-config-store"
import { ConfigAgent } from "../config/agent"
import { PermissionV2 } from "../permission"
import { AppProcess } from "../process"
import type { Commands } from "../session/runner/quality"
import { QualityProvision } from "../session/runner/quality-provision"
import { Shell } from "../shell"
import { Quality as QualitySchema } from "@novaclaw/schema/quality"
import { QualityDetect } from "../session/runner/quality-detect"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "quality_provision"
const VERIFY_TIMEOUT_MS = 90_000

export const description =
  "Provision this project's QUALITY commands (QE): scan the project's own manifests — " +
  "package.json, Cargo.toml, go.mod, pyproject.toml, requirements.txt, setup.py, Makefile, " +
  "CMakeLists.txt, build.gradle, pom.xml, *.sln, *.csproj, Gemfile — for typecheck/test/lint " +
  "commands, verify each candidate actually runs (a red check still verifies — only a missing " +
  "toolchain drops it), and save the result to this officer's Quality settings. " +
  "Pass explicit `commands` to override or fill gaps; a per-file " +
  "`check` or `syntax` command may use `{file}` for the path of the file that was just written. " +
  "Newly saved commands activate for future sessions."

export const manifestsToRead = (entries: readonly string[]): readonly string[] =>
  QualityProvision.MANIFEST_READS.filter((manifest) => entries.includes(manifest))

const CommandOverrides = QualitySchema.Commands

export const Input = Schema.Struct({
  commands: CommandOverrides.pipe(Schema.optional).annotate({
    description:
      "Explicit command overrides (win over the scan). Use when the scan missed something or proposed the wrong runner. `check` and `syntax` run PER WRITTEN FILE, so give them a `{file}` placeholder (e.g. `ruff check {file}`); `typecheck`, `test` and `lint` are whole-project and take no file.",
  }),
  verify: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Run each candidate once to verify the toolchain exists (default true). Failing checks still count as verified — only 'command not found' drops a candidate.",
  }),
  write: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Save the resolved commands to this officer's Quality settings (default true).",
  }),
})

export const Output = Schema.Struct({
  commands: CommandOverrides,
  dropped: Schema.Array(Schema.String),
  evidence: Schema.Array(Schema.String),
  written: Schema.Boolean,
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) => {
  const resolved = Object.entries(output.commands)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}: ${value}`)
  return [
    resolved.length
      ? `Provisioned quality commands:\n${resolved.join("\n")}`
      : "No quality commands could be resolved.",
    output.dropped.length ? `Dropped (toolchain missing or hung): ${output.dropped.join("; ")}` : "",
    output.written
      ? "Saved to this officer's Quality settings — active on the next turn."
      : "Not saved (write: false or nothing resolved).",
    "Missing toolchains are installed via bash under its own approval — never automatically.",
  ]
    .filter(Boolean)
    .join("\n")
}

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const permission = yield* PermissionV2.Service
    const location = yield* Location.Service
    const appProcess = yield* AppProcess.Service
    const agents = yield* AgentConfigStore.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const directory = location.directory
                const proposal = yield* QualityDetect.detect(directory)
                const problem = QualityProvision.overrideProblem(input.commands ?? {})
                if (problem !== undefined) return yield* Effect.fail(new ToolFailure({ message: problem }))
                const merged: { -readonly [K in keyof Commands]: Commands[K] } = { ...proposal.commands }
                for (const [key, value] of Object.entries(input.commands ?? {}))
                  if (value) merged[key as keyof Commands] = value
                const candidates = Object.entries(merged).filter(([, value]) => Boolean(value)) as Array<
                  [keyof Commands, string]
                >
                if (candidates.length === 0)
                  return yield* Effect.fail(
                    new ToolFailure({
                      message:
                        "No quality-command candidates: the scan found no known manifests and no explicit commands were passed. Inspect the project and re-call with explicit commands.",
                    }),
                  )
                const source = {
                  type: "tool" as const,
                  messageID: context.assistantMessageID,
                  callID: context.toolCallID,
                }
                yield* permission.assert({
                  action: "provision",
                  resources: candidates.map(([key, command]) => `${key}: ${command}`),
                  save: candidates.map(([key, command]) => `${key}: ${command}`),
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source,
                })
                for (const [, template] of candidates) {
                  const command = QualityProvision.verifiableCommand(template)
                  yield* permission.assert({
                    action: "bash",
                    resources: [command],
                    save: [command],
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source,
                  })
                }
                const dropped: string[] = []
                if (input.verify !== false) {
                  const shell = Shell.agentDefault()
                  for (const [key, template] of [...candidates]) {
                    const command = QualityProvision.verifiableCommand(template)
                    const run = yield* appProcess
                      .run(
                        ChildProcess.make(command, [], {
                          cwd: directory,
                          shell,
                          stdin: "ignore",
                          detached: process.platform !== "win32",
                          forceKillAfter: Duration.seconds(3),
                        }),
                        { combineOutput: true, timeout: Duration.millis(VERIFY_TIMEOUT_MS), maxOutputBytes: 16_384 },
                      )
                      .pipe(
                        Effect.map((result) => ({
                          exit: result.exitCode,
                          output: result.output?.toString("utf8") ?? "",
                        })),
                        Effect.catchTag("AppProcessError", (error) =>
                          Effect.succeed({
                            exit: undefined,
                            output: String(error.stderr ?? error.message ?? ""),
                            timedOut: /Timed out/i.test(
                              String((error.cause as { message?: string } | undefined)?.message ?? ""),
                            ),
                          }),
                        ),
                      )
                    const verdict = QualityProvision.classifyRun(run)
                    if (verdict !== "ran") {
                      dropped.push(`${key} (${template}) — ${verdict}`)
                      delete merged[key]
                    }
                  }
                }
                const remaining = Object.entries(merged).filter(([, value]) => Boolean(value))
                let written = false
                if (input.write !== false && remaining.length > 0) {
                  const officerID = String(context.agent)
                  const layers = (yield* agents.agents())[officerID] ?? []
                  const last = layers.at(-1)
                  const next = {
                    ...last,
                    qualityConfig: { ...(last?.qualityConfig ?? {}), commands: merged },
                  } as ConfigAgent.Info
                  yield* agents.setLayers(officerID, [...layers.slice(0, -1), next])
                  written = true
                }
                return { commands: merged, dropped, evidence: proposal.evidence, written }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = PermissionV2.denialMessage(error)
                  if (denial) return new ToolFailure({ message: denial })
                  return new ToolFailure({
                    message: `quality_provision failed: ${error instanceof Error ? error.message : String(error)}`,
                  })
                }),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/quality-provision",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, Location.node, AppProcess.node, AgentConfigStore.node],
})
