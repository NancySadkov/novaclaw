import fs from "fs/promises"
import { realpathSync } from "node:fs"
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
import { PermissionV2 } from "@novaclaw/core/permission"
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
const assertions: PermissionV2.AssertInput[] = []
const runs: Array<{
  readonly command: string
  readonly cwd?: string
  readonly shell?: string | boolean
  readonly options?: AppProcess.RunOptions
  readonly extendEnv?: boolean
  readonly env?: Record<string, string | undefined>
}> = []
let denyAction: string | undefined
let denyResource: string | undefined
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
let afterPermission = (_input: PermissionV2.AssertInput): Effect.Effect<void> => Effect.void

const permission = Layer.succeed(
  PermissionV2.Service,
  PermissionV2.Service.of({
    assert: (input) =>
      Effect.sync(() => assertions.push(input)).pipe(
        Effect.andThen(Effect.suspend(() => afterPermission(input))),
        Effect.andThen(
          input.action === denyAction || input.resources.includes(denyResource ?? "\0")
            ? Effect.fail(new PermissionV2.DeniedError({ rules: [] }))
            : Effect.void,
        ),
      ),
    ask: () => Effect.die("unused"),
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
  assertions.length = 0
  runs.length = 0
  denyAction = undefined
  denyResource = undefined
  hang = false
  afterPermission = () => Effect.void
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
          [PermissionV2.node, permission],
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
            expect(yield* toolDefinitions(registry, [{ action: "bash", resource: "*", effect: "deny" }])).toEqual([])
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
            expect(assertions).toMatchObject([{ sessionID, action: "bash", resources: ["pwd"], save: ["pwd"] }])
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

  it.live("rejects a workdir that stops being a directory during approval", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const workdir = path.join(tmp.path, "src")
        afterPermission = (input) =>
          input.action === "bash"
            ? Effect.promise(async () => {
                await fs.rm(workdir, { recursive: true })
                await fs.writeFile(workdir, "not a directory")
              }).pipe(Effect.orDie)
            : Effect.void
        return Effect.promise(() => fs.mkdir(workdir)).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) => executeTool(registry, call({ command: "pwd", workdir: "src" }))),
          ),
          Effect.andThen(
            Effect.sync(() => {
              expect(runs).toEqual([])
              expect(assertions.map((input) => input.action)).toEqual(["bash"])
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

  it.live("judges every parsed chain segment before starting one process", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          executeTool(registry, call({ command: "git status && rm -rf build" })),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions.map((item) => item.resources)).toEqual([["git status"], ["rm -rf build"]])
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("a denied tail segment prevents the whole chain from starting", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        denyResource = "rm -rf /"
        return withTool(tmp.path, (registry) => executeTool(registry, call({ command: "ls && rm -rf /" }))).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions.map((item) => item.resources)).toEqual([["ls"], ["rm -rf /"]])
              expect(runs).toEqual([])
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("judges nested shell substitutions as their own segments", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          executeTool(registry, call({ command: "echo $(git status && rm -rf build)" })),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions.map((item) => item.resources)).toEqual([
                ["echo $(git status && rm -rf build)"],
                ["git status"],
                ["rm -rf build"],
              ])
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("forces dynamic redirect syntax to ask instead of guessing", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) => executeTool(registry, call({ command: "echo hi > $TARGET" }))).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions).toHaveLength(1)
              expect(assertions[0]).toMatchObject({
                action: "bash",
                resources: ["echo hi > $TARGET"],
                minimumEffect: "ask",
                metadata: { approvalReduction: "dynamic-redirect-target" },
              })
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("routes an existing redirect target through an exact write ask", () =>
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
              expect(assertions.map((item) => item.action)).toEqual(["bash", "write"])
              expect(assertions[1]).toMatchObject({
                resources: ["result.txt"],
                minimumEffect: "ask",
                metadata: { shellRedirect: true, append: false },
              })
              expect(runs).toHaveLength(1)
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("routes an external redirect through directory approval and the exact write ask", () =>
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
              expect(assertions.map((item) => item.action)).toEqual(["bash", "external_directory_write", "write"])
              expect(assertions[2]?.resources).toEqual([realpathSync(target).replaceAll("\\", "/")])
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

  it.live("refuses when a new redirect target appears during approval", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const target = path.join(tmp.path, "appeared.txt")
        afterPermission = (input) =>
          input.action === "create"
            ? Effect.promise(() => fs.writeFile(target, "raced")).pipe(Effect.orDie)
            : Effect.void
        return withTool(tmp.path, (registry) =>
          executeTool(registry, call({ command: "echo after > appeared.txt" })),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions.map((item) => item.action)).toEqual(["bash", "create"])
              expect(runs).toEqual([])
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("approves an explicit external workdir before bash execution", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        return withTool(active.path, (registry) =>
          executeTool(registry, call({ command: "pwd", workdir: outside.path })),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              expect(assertions.map((item) => item.action)).toEqual(["external_directory_write", "bash"])
              const root = realpathSync(outside.path).replaceAll("\\", "/")
              expect(assertions[0]).toMatchObject({
                resources: [root],
                save: [`${root}/*`],
                metadata: { targets: [root] },
              })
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

  it.live("does not execute after external-directory or bash denial", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) =>
        Effect.gen(function* () {
          reset()
          denyAction = "external_directory_write"
          yield* withTool(active.path, (registry) =>
            executeTool(registry, call({ command: "pwd", workdir: outside.path })),
          )
          expect(assertions.map((item) => item.action)).toEqual(["external_directory_write"])
          expect(runs).toEqual([])

          reset()
          denyAction = "bash"
          yield* withTool(active.path, (registry) => executeTool(registry, call({ command: "pwd" })))
          expect(assertions.map((item) => item.action)).toEqual(["bash"])
          expect(runs).toEqual([])
        }),
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )

  it.live("reports external command arguments as advisory warnings without enforcing approval", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        denyAction = "external_directory"
        const target = path.join(outside.path, "secret.txt")
        return withTool(active.path, (registry) => settleTool(registry, call({ command: `cat ${target}` }))).pipe(
          Effect.andThen((settled) =>
            Effect.sync(() => {
              expect(assertions.map((item) => item.action)).toEqual(["bash"])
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
            expect(assertions.map((input) => input.action)).toEqual(["bash"])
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

  it.live("an ATTENDED session still asks first, exactly where it always did", () =>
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
                slug: "bash-attended",
                directory: tmp.path,
                title: "bash-attended",
                version: "test",
                type: "interactive",
              })
              .onConflictDoNothing()
              .run()
              .pipe(Effect.orDie)
            yield* executeTool(registry, call({ command: "pwd" }))
            expect(assertions.map((input) => input.action)).toEqual(["bash"])
            expect(runs.length).toBe(1)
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
})

