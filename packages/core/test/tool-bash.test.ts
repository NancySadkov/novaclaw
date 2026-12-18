import { projectFolders } from "./lib/access"
import fs from "fs/promises"
import { realpathSync, writeFileSync } from "node:fs"
import path from "path"
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer, Stream } from "effect"
import { ChildProcess } from "effect/unstable/process"
import { AgentJail } from "@novaclaw/core/agent-jail"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Database } from "@novaclaw/core/database/database"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Config } from "@novaclaw/core/config"
import { SessionTable } from "@novaclaw/core/session/sql"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { Access } from "@novaclaw/core/access"
import { AppProcess } from "@novaclaw/core/process"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { BashTool } from "@novaclaw/core/tool/bash"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { shippedAgentShellAvailable, useShippedAgentShell } from "./fixture/agent-shell"
import { testEffect } from "./lib/effect"
import { toolIdentity, executeTool, settleTool, toolDefinitions } from "./lib/tool"

const sessionID = SessionV2.ID.make("ses_bash_tool_test")
const runs: Array<{
  readonly command: string
  readonly cwd?: string
  readonly shell?: string | boolean
  readonly options?: AppProcess.RunOptions
  readonly extendEnv?: boolean
  readonly env?: Record<string, string | undefined>
}> = []
let result: AppProcess.RunResult = {
  command: "mock",
  exitCode: 0,
  output: Buffer.from("hello\n"),
  stdout: Buffer.from("hello\n"),
  stderr: Buffer.alloc(0),
  outputTruncated: false,
  stdoutTruncated: false,
  stderrTruncated: false,
}
let hang = false
let afterCheck = (_request: Access.Request): Effect.Effect<void> => Effect.void

const checks: Access.Request[] = []
let refuse = false
const permission = Layer.succeed(
  Access.Service,
  Access.Service.of({
    folders: () => projectFolders(),
    check: (request) =>
      Effect.sync(() => {
        checks.push(request)
      }).pipe(
        Effect.andThen(afterCheck(request)),
        Effect.andThen(
          refuse
            ? Effect.fail(
                new Access.DeniedError({
                  need: request.need,
                  subjects: request.subjects,
                  reason: "outside-folders",
                  folders: ["/project"],
                }),
              )
            : Effect.void,
        ),
      ),
    fullAccess: () => Effect.succeed(false),
  }),
)
const appProcess = Layer.succeed(
  AppProcess.Service,
  AppProcess.Service.of({
    run: (command: ChildProcess.Command) =>
      Effect.succeed({
        command: command._tag === "StandardCommand" ? command.command : "",
        exitCode: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    spawn: (command: ChildProcess.Command) =>
      Effect.sync(() => {
        if (command._tag !== "StandardCommand") throw new Error("expected standard command")
        const options = command.options as {
          readonly cwd?: string
          readonly shell?: string | boolean
          readonly extendEnv?: boolean
          readonly env?: Record<string, string | undefined>
        }
        runs.push({
          command: command.command,
          cwd: options.cwd,
          shell: options.shell,
          extendEnv: options.extendEnv,
          env: options.env,
        })
        return {
          all: Stream.fromIterable([result.output]),
          stdout: Stream.fromIterable([result.stdout]),
          stderr: Stream.fromIterable([result.stderr]),
          exitCode: hang ? Effect.never : Effect.succeed(result.exitCode),
        }
      }),
  } as unknown as AppProcess.Interface),
)
let configEntries: ConstructorParameters<typeof Config.Document>[0]["info"] | undefined
const config = Layer.succeed(
  Config.Service,
  Config.Service.of({
    entries: () =>
      Effect.succeed(
        configEntries === undefined ? [] : [new Config.Document({ type: "document", info: configEntries })],
      ),
  }),
)

const reset = () => {
  configEntries = undefined
  checks.length = 0
  runs.length = 0
  refuse = false
  hang = false
  afterCheck = () => Effect.void
  result = {
    command: "mock",
    exitCode: 0,
    output: Buffer.from("hello\n"),
    stdout: Buffer.from("hello\n"),
    stderr: Buffer.alloc(0),
    outputTruncated: false,
    stdoutTruncated: false,
    stderrTruncated: false,
  }
}

const withTool = <A, E, R>(
  directory: string,
  body: (registry: ToolRegistry.Interface) => Effect.Effect<A, E, R>,
  processLayer: Layer.Layer<AppProcess.Service> = appProcess,
) => {
  const activeLocation = Layer.succeed(
    Location.Service,
    Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
  )
  return Effect.gen(function* () {
    return yield* body(yield* ToolRegistry.Service)
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(
        LayerNode.group([
          Database.node,
          ToolRegistry.node,
          ToolRegistry.toolsNode,
          LocationMutation.node,
          BashTool.node,
          AgentConfigStore.node,
        ]),
        [
          [Location.node, activeLocation],
          [Access.node, permission],
          [AppProcess.node, processLayer],
          [Config.node, config],
          [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
        ],
      ),
    ),
  )
}

const call = (input: Partial<typeof BashTool.Input.Type>, id = "call-bash") => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "bash", input: { title: "Run a command", ...input } },
})

const it = testEffect(Layer.empty)

const restoreAgentShell = useShippedAgentShell()
afterAll(restoreAgentShell)
const itShippedShell = shippedAgentShellAvailable ? it.live : it.live.skip

describe("BashTool", () => {
  it.live("REFUSES a shell shortcut at an image by default, without running anything", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          const output = yield* withTool(tmp.path, (registry) =>
            executeTool(registry, call({ command: "base64 icon_004.png" })),
          )
          expect(JSON.stringify(output)).toContain("icon_004.png")
          expect(runs).toEqual([])
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("REFUSES a call with no title - the row's caption is the caller's to write", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          const result = yield* withTool(tmp.path, (registry) =>
            executeTool(registry, {
              sessionID,
              ...toolIdentity,
              call: { type: "tool-call" as const, id: "call-no-title", name: "bash", input: { command: "echo hi" } },
            }),
          )
          expect(JSON.stringify(result)).toContain("Shell calls need a title")
          expect(runs).toEqual([])
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("RUNS a titleless call when this officer switched captions off", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          reset()
          yield* withTool(tmp.path, (registry) =>
            Effect.gen(function* () {
              const store = yield* AgentConfigStore.Service
              yield* store.setLayers(String(toolIdentity.agent), [ConfigAgent.Info.make({ toolLabels: false })])
              yield* executeTool(registry, {
                sessionID,
                ...toolIdentity,
                call: { type: "tool-call" as const, id: "call-untitled", name: "bash", input: { command: "echo hi" } },
              })
            }),
          )
          expect(runs.length).toBe(1)
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("and RUNS it when harness_drives.imageShortcut is off - the switch reaches the tool", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) =>
        Effect.gen(function* () {
          reset()
          configEntries = { harness_drives: { imageShortcut: false } } as never
          yield* withTool(tmp.path, (registry) => executeTool(registry, call({ command: "base64 icon_004.png" })))
          expect(runs.length).toBe(1)
        }),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("registers and returns structured successful output from the active Location", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          Effect.gen(function* () {
            const definitions = yield* toolDefinitions(registry)
            expect(definitions.map((tool) => tool.name)).toEqual(["bash"])
            expect(definitions[0]?.inputSchema).toHaveProperty("properties.background")
            expect(definitions[0]?.inputSchema).not.toHaveProperty("properties.description")
            expect(definitions[0]?.outputSchema).not.toHaveProperty("properties.output")
            expect(definitions[0]?.outputSchema).not.toHaveProperty("properties.command")
            expect(definitions[0]?.outputSchema).not.toHaveProperty("properties.cwd")
            expect(yield* toolDefinitions(registry, (name) => name !== "bash")).toEqual([])
            expect(yield* settleTool(registry, call({ command: "pwd" }))).toEqual({
              result: {
                type: "content",
                value: [
                  { type: "text", text: "hello\n" },
                  { type: "text", text: "Command exited with code 0." },
                ],
              },
              output: {
                structured: {
                  exit: 0,
                  truncated: false,
                },
                content: [
                  { type: "text", text: "hello\n" },
                  { type: "text", text: "Command exited with code 0." },
                ],
              },
            })
            expect(runs).toHaveLength(1)
            expect(runs[0]?.command).toContain("pwd")
            if (shippedAgentShellAvailable) expect(runs[0]?.command).toEndWith("\npwd")
            expect(runs[0]?.cwd).toBe(realpathSync(tmp.path))
            expect(checks).toMatchObject([{ sessionID, need: "write", subjects: [realpathSync(tmp.path)] }])
          }),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("resolves a relative workdir from the active Location", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return Effect.promise(() => fs.mkdir(path.join(tmp.path, "src"))).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) => executeTool(registry, call({ command: "pwd", workdir: "src" }))),
          ),
          Effect.andThen(
            Effect.sync(() => expect(runs).toMatchObject([{ cwd: realpathSync(path.join(tmp.path, "src")) }])),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("rejects a workdir that stops being a directory during the access check", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const workdir = path.join(tmp.path, "src")
        afterCheck = () =>
          Effect.promise(async () => {
            await fs.rm(workdir, { recursive: true })
            await fs.writeFile(workdir, "not a directory")
          }).pipe(Effect.orDie)
        return Effect.promise(() => fs.mkdir(workdir)).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) => executeTool(registry, call({ command: "pwd", workdir: "src" }))),
          ),
          Effect.andThen(
            Effect.sync(() => {
              expect(runs).toEqual([])
              expect(checks.map((request) => request.need)).toEqual(["write"])
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  if (process.platform !== "win32") {
    it.live("executes a real shell command through AppProcess", () =>
      Effect.acquireUseRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => {
          reset()
          return withTool(
            tmp.path,
            (registry) => settleTool(registry, call({ command: "printf core-bash" })),
            LayerNode.compile(AppProcess.node),
          ).pipe(
            Effect.andThen((settled) =>
              Effect.sync(() => {
                expect(settled.result).toEqual({
                  type: "content",
                  value: [
                    { type: "text", text: "core-bash" },
                    { type: "text", text: "Command exited with code 0." },
                  ],
                })
                expect(settled.output?.structured).toMatchObject({
                  exit: 0,
                })
                expect(settled.output?.structured).not.toHaveProperty("output")
              }),
            ),
          )
        },
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      ),
    )
  }

  it.live("checks an existing redirect target as a write", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return Effect.promise(() => fs.writeFile(path.join(tmp.path, "result.txt"), "before")).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) => executeTool(registry, call({ command: "echo after > result.txt" }))),
          ),
          Effect.andThen(
            Effect.sync(() => {
              expect(checks.map((request) => request.need)).toEqual(["write", "write"])
              expect(checks[1]?.subjects).toEqual([realpathSync(path.join(tmp.path, "result.txt"))])
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("checks an external redirect target by its real path", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        const target = path.join(outside.path, "result.txt")
        return Effect.promise(() => fs.writeFile(target, "before")).pipe(
          Effect.andThen(
            withTool(active.path, (registry) => executeTool(registry, call({ command: `echo after > "${target}"` }))),
          ),
          Effect.andThen(
            Effect.sync(() => {
              expect(checks.map((request) => request.need)).toEqual(["write", "write"])
              expect(checks[1]?.subjects).toEqual([realpathSync(target)])
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )

  it.live("checks an explicit external workdir before bash execution", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        return withTool(active.path, (registry) =>
          executeTool(registry, call({ command: "pwd", workdir: outside.path })),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(checks).toMatchObject([{ need: "write", subjects: [realpathSync(outside.path)] }])
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )

  it.live("does not execute when the workdir is refused", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) =>
        Effect.gen(function* () {
          reset()
          refuse = true
          yield* withTool(active.path, (registry) =>
            executeTool(registry, call({ command: "pwd", workdir: outside.path })),
          )
          expect(checks.map((request) => request.need)).toEqual(["write"])
          expect(runs).toEqual([])
        }),
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )

  it.live("reports external command arguments as advisory warnings without checking them", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        const target = path.join(outside.path, "secret.txt")
        return withTool(active.path, (registry) => settleTool(registry, call({ command: `cat ${target}` }))).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(checks.map((request) => request.subjects)).toEqual([[realpathSync(active.path)]])
              expect(runs).toHaveLength(1)
              expect(settled.output?.structured).toMatchObject({
                truncated: false,
              })
              expect(settled.output?.structured).not.toHaveProperty("warnings")
              expect(settled.output?.content[1]).toMatchObject({
                type: "text",
                text: expect.stringContaining("Warnings:"),
              })
            }),
          ),
        )
      },
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )

  it.live("search patterns and script literals cannot fault the advisory path scan", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          Effect.gen(function* () {
            const commands = [
              String.raw`grep -n '/\*\|\*/' source.cpp`,
              String.raw`sed -n '/\*\|\*/p' source.cpp`,
              String.raw`python -c 'print("/\\*\\|\\*/")'`,
              "printf sibling",
            ]
            for (const command of commands) {
              const settled = yield* settleTool(registry, call({ command }))
              expect(settled.output?.structured).toMatchObject({ exit: 0 })
            }
            expect(runs).toHaveLength(commands.length)
          }),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("reduces an oversized soft wait and executes the command once", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          settleTool(registry, call({ command: "printf result", timeout: 900_000 })),
        ).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.structured).toMatchObject({ exit: 0 })
              expect(runs).toHaveLength(1)
              expect(JSON.stringify(settled.output?.content)).toContain("reduced from 900000 ms")
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("keeps non-zero exits useful", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        result = { ...result, exitCode: 7, output: Buffer.from("HEAD full output TAIL") }
        return withTool(tmp.path, (registry) => settleTool(registry, call({ command: "false" }, "call-overflow"))).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.content[1]).toMatchObject({
                type: "text",
                text: expect.stringContaining("Command exited with code 7"),
              })
              expect(settled.output?.structured).toMatchObject({
                exit: 7,
                truncated: false,
              })
              expect(settled.output?.content[0]).toEqual({ type: "text", text: "HEAD full output TAIL" })
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("surfaces bounded process-capture truncation", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        result = { ...result, output: Buffer.alloc(BashTool.MAX_CAPTURE_BYTES + 16, 0x78) }
        return withTool(tmp.path, (registry) => settleTool(registry, call({ command: "verbose" }))).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.structured).toMatchObject({ truncated: true })
              expect(settled.output?.content[0]).toMatchObject({
                type: "text",
                text: expect.stringContaining("output capture truncated"),
              })
              expect(settled.output?.structured).not.toHaveProperty("resource")
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("an UNATTENDED session's bash is ALLOWED by default and runs (owner 2026-07-30)", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          Effect.gen(function* () {
            const { db } = yield* Database.Service
            yield* db
              .insert(SessionTable)
              .values({
                id: sessionID,
                slug: "bash-unattended",
                directory: tmp.path,
                title: "bash-unattended",
                version: "test",
                type: "goal-oriented",
              })
              .onConflictDoNothing()
              .run()
              .pipe(Effect.orDie)

            const settled = yield* settleTool(registry, call({ command: "pwd" }))
            const backend = AgentJail.probe()
            expect(checks.map((request) => request.need)).toEqual(["write"])
            expect(runs.length).toBe(1)
            expect((settled.result as { readonly type?: unknown }).type).not.toBe("error")
            const spawned = runs[0]!
            expect(spawned.extendEnv ?? false, "an unattended command inherited the operator's env").toBe(false)
            if (!(backend.fs && backend.net)) {
              expect(spawned.shell).toBeTruthy()
            }
          }),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("returns a useful timeout settlement", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        hang = true
        return withTool(tmp.path, (registry) => settleTool(registry, call({ command: "sleep 60", timeout: 10 }))).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.content[1]).toMatchObject({
                type: "text",
                text: expect.stringContaining("Still running after the soft deadline"),
              })
              expect(settled.output?.structured).toMatchObject({
                timeout: true,
                truncated: false,
              })
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("starts an explicit background job without spending the soft deadline", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        hang = true
        return withTool(tmp.path, (registry) =>
          settleTool(registry, call({ command: "serve forever", background: true, timeout: 60_000 })),
        ).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.content[1]).toMatchObject({
                type: "text",
                text: expect.stringContaining("Started in the background"),
              })
              expect(settled.output?.structured).toMatchObject({
                background: true,
                running: true,
                truncated: false,
                job: expect.stringMatching(/^job_/),
              })
              expect(settled.output?.structured).not.toHaveProperty("timeout")
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  itShippedShell("treats a POSIX ampersand as supervised background work", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        hang = true
        return withTool(tmp.path, (registry) =>
          settleTool(registry, call({ command: "serve forever >/dev/null 2>&1 &", timeout: 60_000 })),
        ).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(settled.output?.structured).toMatchObject({
                background: true,
                running: true,
                job: expect.stringMatching(/^job_/),
              })
              expect(settled.output?.structured).not.toHaveProperty("timeout")
              expect(runs).toHaveLength(1)
              expect(runs[0]?.command).toContain("serve forever >/dev/null 2>&1 &")
              expect(runs[0]?.command).toContain("trap __novaclaw_wait_for_owned_children EXIT")
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  itShippedShell(
    "keeps the real shell job alive until an ampersand child with closed pipes exits",
    () =>
      Effect.acquireUseRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => {
          reset()
          return withTool(
            tmp.path,
            (registry) =>
              Effect.gen(function* () {
                const startedAt = Date.now()
                const started = yield* settleTool(
                  registry,
                  call({ command: "sleep 1 >/dev/null 2>&1 &", timeout: 60_000 }, "call-ampersand-live"),
                )
                const structured = started.output?.structured as { readonly job?: unknown } | undefined
                const job = structured?.job
                expect(started.output?.structured).toMatchObject({ background: true, running: true })
                expect(Date.now() - startedAt).toBeLessThan(900)
                expect(typeof job).toBe("string")
                if (typeof job !== "string") throw new Error("background launch returned no job id")

                const finished = yield* settleTool(
                  registry,
                  call({ job, action: "wait", timeout: 3_000 }, "call-ampersand-wait"),
                )
                expect(finished.output?.structured).toMatchObject({ running: false, exit: 0 })
              }),
            LayerNode.compile(AppProcess.node),
          )
        },
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      ),
    10_000,
  )

  itShippedShell("🔴 a /c/ drive path reaches the agent with a note that this shell writes drives as C:/", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(
          tmp.path,
          (registry) =>
            Effect.gen(function* () {
              const settled = yield* settleTool(registry, call({ command: "ls /c/Windows", timeout: 30_000 }, "call-drive"))
              const text = JSON.stringify(settled.output)
              if (process.platform === "win32") expect(text).toContain("Write drive paths as C:/")
              else expect(text).not.toContain("Write drive paths")
            }),
          LayerNode.compile(AppProcess.node),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  itShippedShell(
    "🔴 a program that crashes reaches the agent as a crash, not as a missing command",
    () =>
      Effect.acquireUseRelease(
        Effect.promise(() => tmpdir()),
        (tmp) => {
          reset()
          writeFileSync(
            path.join(tmp.path, "crash.c"),
            "#include <stdlib.h>\n#include <string.h>\nint main(void){char*p=malloc(8);memset(p,7,4096);free(p);return 0;}\n",
          )
          return withTool(
            tmp.path,
            (registry) =>
              Effect.gen(function* () {
                const settled = yield* settleTool(
                  registry,
                  call({ command: "gcc -O0 crash.c -o crash.exe && ./crash.exe", timeout: 60_000 }, "call-crash"),
                )
                const text = JSON.stringify(settled.output)
                if (process.platform === "win32") expect(text).toMatch(/0xc0000374|0xc0000005/i)
                expect(text).not.toMatch(/Command exited with code 127/)
              }),
            LayerNode.compile(AppProcess.node),
          )
        },
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      ),
    60_000,
  )
})

