import { projectFolders } from "./lib/access"
import fs from "fs/promises"
import { createHash } from "crypto"
import path from "path"
import { fileURLToPath } from "url"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { FileMutation } from "@novaclaw/core/file-mutation"
import { Database } from "@novaclaw/core/database/database"
import { SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { FileObservation } from "@novaclaw/core/file-observation"
import { Image } from "@novaclaw/core/image"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { Access } from "@novaclaw/core/access"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ReadTool } from "@novaclaw/core/tool/read"
import { WriteTool } from "@novaclaw/core/tool/write"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { toolIdentity, executeTool, settleTool, toolDefinitions } from "./lib/tool"

const sessionID = SessionV2.ID.make("ses_write_tool_test")
const writes: string[] = []
let refuse = false
const checks: Access.Request[] = []

const observations = Layer.succeed(
  FileObservation.Service,
  FileObservation.Service.of({
    snapshot: () => Effect.die("unused"),
    record: () => Effect.die("unused"),
    wrote: () => Effect.void,
    validate: ({ target }) =>
      !path.basename(target.canonical).startsWith("unobserved")
        ? Effect.promise(() => fs.readFile(target.canonical)).pipe(
            Effect.map((content) => createHash("sha256").update(content).digest("hex")),
            Effect.orDie,
          )
        : Effect.fail(new FileObservation.InvalidError({ reason: "missing" })),
  }),
)

const permission = Layer.succeed(
  Access.Service,
  Access.Service.of({
    folders: () => projectFolders(),
    check: (request) =>
      Effect.sync(() => {
        checks.push(request)
      }).pipe(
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

const reset = () => {
  checks.length = 0
  writes.length = 0
  refuse = false
}

const filesystem = Layer.effect(
  FSUtil.Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    return FSUtil.Service.of({
      ...fs,
      writeWithDirs: (target, content, mode) =>
        fs.writeWithDirs(target, content, mode).pipe(Effect.tap(() => Effect.sync(() => writes.push(target)))),
      writeFileString: (target, content, options) =>
        fs.writeFileString(target, content, options).pipe(Effect.tap(() => Effect.sync(() => writes.push(target)))),
    })
  }),
).pipe(Layer.provide(LayerNode.compile(FSUtil.node)))

const withTool = <A, E, R>(directory: string, body: (registry: ToolRegistry.Interface) => Effect.Effect<A, E, R>) => {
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
          ToolRegistry.node,
          ToolRegistry.toolsNode,
          LocationMutation.node,
          FileMutation.node,
          FileObservation.node,
          WriteTool.node,
        ]),
        [
          [FSUtil.node, filesystem],
          [Location.node, activeLocation],
          [Access.node, permission],
          [FileObservation.node, observations],
          [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
        ],
      ),
    ),
  )
}

const current: SessionExecutionAttempt.CurrentInterface = {
  fence: { attemptID: "exe_tool_observation", generation: 1 },
  advance: () => Effect.void,
  toolDispatched: () => Effect.void,
  toolSettled: () => Effect.void,
  providerStarted: () => Effect.void,
  providerToolProtocol: () => Effect.void,
  providerSettled: () => Effect.void,
  servedBy: () => Effect.void,
  providerRecovery: () => Effect.succeed(undefined),
}
const noImage = Layer.succeed(
  Image.Service,
  Image.Service.of({
    inspect: () => Effect.fail(new Image.ResizerUnavailableError()),
    normalize: () => Effect.fail(new Image.ResizerUnavailableError()),
  }),
)
const withObservedTools = <A, E, R>(
  directory: string,
  body: (registry: ToolRegistry.Interface) => Effect.Effect<A, E, R>,
) => {
  const activeLocation = Layer.succeed(
    Location.Service,
    Location.Service.of(location({ directory: AbsolutePath.make(directory) })),
  )
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({ id: sessionID, slug: sessionID, directory, title: "t", version: "t" })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionMessageTable)
      .values({ id: toolIdentity.assistantMessageID, session_id: sessionID, type: "assistant", seq: 1, data: {} as never })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    return yield* body(yield* ToolRegistry.Service)
  }).pipe(
    Effect.provideService(SessionExecutionAttempt.Current, current),
    Effect.provide(
      AppNodeBuilder.build(
        LayerNode.group([Database.node, ToolRegistry.node, ToolRegistry.toolsNode, ReadTool.node, WriteTool.node]),
        [
          [FSUtil.node, filesystem],
          [Location.node, activeLocation],
          [Access.node, permission],
          [Image.node, noImage],
          [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
        ],
      ),
    ),
  )
}

const call = (input: typeof WriteTool.Input.Type, id = "call-write") => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "write", input },
})

const it = testEffect(Layer.empty)

describe("WriteTool", () => {
  it.live("writes a Bash drive path into its Windows project as an inside path", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          Effect.gen(function* () {
            if (process.platform !== "win32") return
            const nativePath = path.join(tmp.path, "bash-alias.txt")
            const normalized = nativePath.replaceAll("\\", "/")
            const bashPath = `/${normalized[0]!.toLowerCase()}${normalized.slice(2)}`
            const result = yield* executeTool(registry, call({ path: bashPath, content: "right file" }))
            expect(result).toEqual({ type: "text", value: "Created file successfully: bash-alias.txt" })
            expect(checks).toMatchObject([{ need: "write", subjects: [nativePath] }])
            expect(yield* Effect.promise(() => fs.readFile(nativePath, "utf8"))).toBe("right file")
          }),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("registers and creates a relative file through FileMutation once", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return withTool(tmp.path, (registry) =>
          Effect.gen(function* () {
            expect((yield* toolDefinitions(registry)).map((tool) => tool.name)).toEqual(["write"])
            const settled = yield* settleTool(registry, call({ path: "src/new.txt", content: "created" }))
            expect(settled).toEqual({
              result: { type: "text", value: "Created file successfully: src/new.txt" },
              output: {
                structured: {
                  operation: "write",
                  target: path.join(yield* Effect.promise(() => fs.realpath(tmp.path)), "src", "new.txt"),
                  resource: "src/new.txt",
                  existed: false,
                },
                content: [{ type: "text", text: "Created file successfully: src/new.txt" }],
              },
            })
            expect(yield* Effect.promise(() => fs.readFile(path.join(tmp.path, "src", "new.txt"), "utf8"))).toBe(
              "created",
            )
            expect(checks).toMatchObject([
              { sessionID, need: "write", subjects: [path.join(yield* Effect.promise(() => fs.realpath(tmp.path)), "src", "new.txt")] },
            ])
            expect(writes).toEqual([path.join(yield* Effect.promise(() => fs.realpath(tmp.path)), "src", "new.txt")])
          }),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("overwrites a relative existing file and reports that it wrote the file", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        return Effect.promise(() => fs.writeFile(path.join(tmp.path, "existing.txt"), "before")).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) =>
              settleTool(registry, call({ path: "existing.txt", content: "after", })),
            ),
          ),
          Effect.andThen((settled) =>
            Effect.gen(function* () {
              expect(settled.result).toEqual({ type: "text", value: "Wrote file successfully: existing.txt" })
              expect(settled.output?.structured).toMatchObject({ resource: "existing.txt", existed: true })
              expect(yield* Effect.promise(() => fs.readFile(path.join(tmp.path, "existing.txt"), "utf8"))).toBe(
                "after",
              )
              expect(writes).toHaveLength(1)
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("refuses an existing-file replacement the session has not read in full", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const target = path.join(tmp.path, "unobserved.txt")
        return Effect.promise(() => fs.writeFile(target, "before")).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) =>
              settleTool(registry, call({ path: "unobserved.txt", content: "blind replacement" })),
            ),
          ),
          Effect.andThen((settled) =>
            Effect.gen(function* () {
              expect(settled.result).toMatchObject({ type: "error" })
              expect(String(settled.result.value)).toContain("needs a complete read of this exact file earlier in this same turn")
              expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("before")
              expect(checks.map((request) => request.need)).toEqual(["write"])
              expect(writes).toEqual([])
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("a complete read in the same turn lets write replace the file, with nothing for the model to carry", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const target = path.join(tmp.path, "roundtrip.txt")
        return Effect.promise(() => fs.writeFile(target, "observed bytes")).pipe(
          Effect.andThen(
            withObservedTools(tmp.path, (registry) =>
              Effect.gen(function* () {
                const read = yield* settleTool(registry, {
                  sessionID,
                  ...toolIdentity,
                  call: { type: "tool-call", id: "call-observe", name: "read", input: { path: "roundtrip.txt" } },
                })
                const structured = read.output?.structured as { observation?: FileObservation.Observed } | undefined
                expect(structured?.observation).toEqual({ coverage: "full" })
                const write = yield* settleTool(registry, call({ path: "roundtrip.txt", content: "replacement" }))
                expect(write.result).toEqual({ type: "text", value: "Wrote file successfully: roundtrip.txt" })
              }),
            ),
          ),
          Effect.andThen(Effect.promise(async () => expect(await fs.readFile(target, "utf8")).toBe("replacement"))),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("a read of only part of the file is named as such, and the file stays untouched", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const target = path.join(tmp.path, "long.txt")
        const original = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join("\n")
        return Effect.promise(() => fs.writeFile(target, original)).pipe(
          Effect.andThen(
            withObservedTools(tmp.path, (registry) =>
              Effect.gen(function* () {
                yield* settleTool(registry, {
                  sessionID,
                  ...toolIdentity,
                  call: { type: "tool-call", id: "call-part", name: "read", input: { path: "long.txt", offset: 1, limit: 5 } },
                })
                const write = yield* settleTool(registry, call({ path: "long.txt", content: "replacement" }))
                expect(write.result).toMatchObject({ type: "error" })
                expect(String(write.result.value)).toContain("Only part of this file was read in this turn")
              }),
            ),
          ),
          Effect.andThen(Effect.promise(async () => expect(await fs.readFile(target, "utf8")).toBe(original))),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("preserves exactly one BOM when overwriting existing files", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const preserved = path.join(tmp.path, "preserved.txt")
        const deduplicated = path.join(tmp.path, "deduplicated.txt")
        return Effect.promise(() =>
          Promise.all([fs.writeFile(preserved, "\uFEFFbefore"), fs.writeFile(deduplicated, "\uFEFFbefore")]),
        ).pipe(
          Effect.andThen(
            withTool(tmp.path, (registry) =>
              Effect.gen(function* () {
                yield* settleTool(
                  registry,
                  call({ path: "preserved.txt", content: "after", }, "call-preserved"),
                )
                yield* settleTool(
                  registry,
                  call(
                    { path: "deduplicated.txt", content: "\uFEFFafter", },
                    "call-deduplicated",
                  ),
                )

                expect(yield* Effect.promise(() => fs.readFile(preserved, "utf8"))).toBe("\uFEFFafter")
                expect(yield* Effect.promise(() => fs.readFile(deduplicated, "utf8"))).toBe("\uFEFFafter")
              }),
            ),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("accepts an absolute file path inside the active Location", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => {
        reset()
        const target = path.join(tmp.path, "absolute.txt")
        return withTool(tmp.path, (registry) => executeTool(registry, call({ path: target, content: "inside" }))).pipe(
          Effect.andThen((result) =>
            Effect.gen(function* () {
              expect(result).toEqual({ type: "text", value: "Created file successfully: absolute.txt" })
              expect(checks.map((request) => request.need)).toEqual(["write"])
              expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("inside")
            }),
          ),
        )
      },
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ),
  )

  it.live("checks an explicit external absolute path by its real path before writing", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) => {
        reset()
        const target = path.join(outside.path, "external.txt")
        return withTool(active.path, (registry) =>
          settleTool(registry, call({ path: target, content: "external" })),
        ).pipe(
          Effect.andThen((settled) =>
            Effect.gen(function* () {
              const canonicalTarget = path.join(yield* Effect.promise(() => fs.realpath(outside.path)), "external.txt")
              expect(checks).toMatchObject([{ need: "write", subjects: [canonicalTarget] }])
              expect(settled.output?.structured).toMatchObject({
                target: canonicalTarget,
                resource: canonicalTarget.replaceAll("\\", "/"),
                existed: false,
              })
              expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("external")
              expect(writes).toEqual([canonicalTarget])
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

  it.live("does not write when access is refused", () =>
    Effect.acquireUseRelease(
      Effect.promise(() => Promise.all([tmpdir(), tmpdir()])),
      ([active, outside]) =>
        Effect.gen(function* () {
          const external = path.join(outside.path, "denied.txt")
          reset()
          refuse = true
          const refused = yield* withTool(active.path, (registry) =>
            executeTool(registry, call({ path: external, content: "blocked" })),
          )
          expect(refused).toMatchObject({ type: "error" })
          expect(String((refused as { value: unknown }).value)).toContain("Not allowed")
          expect(checks.map((request) => request.need)).toEqual(["write"])
          expect(writes).toEqual([])
        }),
      ([active, outside]) =>
        Effect.promise(() =>
          Promise.all([active[Symbol.asyncDispose](), outside[Symbol.asyncDispose]()]).then(() => undefined),
        ),
    ),
  )
})

test("keeps the locked write schema", async () => {
  const definition = await Effect.runPromise(
    withTool(path.dirname(fileURLToPath(import.meta.url)), (registry) => toolDefinitions(registry)),
  )
  const schema = definition[0]?.inputSchema as { readonly properties?: Record<string, unknown> }

  expect(Object.keys(schema.properties ?? {}).sort()).toEqual(["content", "path"])
})
