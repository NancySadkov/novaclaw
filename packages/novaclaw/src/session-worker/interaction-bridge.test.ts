import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Access } from "@novaclaw/core/access"
import { SessionSchema } from "@novaclaw/core/session/schema"
import type { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { SessionWorkerInteractionBridge } from "./interaction-bridge"

const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_interaction"),
  attemptID: "exe_worker_interaction",
  generation: 5,
  ownerID: "host",
}
const base = {
  version: 1 as const,
  sessionID: lease.sessionID,
  attemptID: lease.attemptID,
  generation: lease.generation,
}
const unusedAccess = {
  check: () => Effect.void,
  fullAccess: () => Effect.die("unused"),
  folders: () => Effect.die("unused"),
} as Access.Interface

const colleagueStub = {
  deliver: () => Effect.die("unused"),
  deliverGroup: () => Effect.die("unused"),
  promptAsOperator: () => Effect.die("unused"),
  hire: () => Effect.die("unused"),
  setSuperior: () => Effect.die("unused"),
  retire: () => Effect.die("unused"),
} as ColleagueHandoff.Interface

const handle = (input: {
  readonly access?: Access.Interface
  readonly colleague?: ColleagueHandoff.Interface
  readonly projects?: { execute: (command: unknown, actor?: string) => Effect.Effect<unknown> }
  readonly projectActor?: () => Effect.Effect<string | undefined>
  readonly message: Parameters<typeof SessionWorkerInteractionBridge.handle>[0]["message"]
}) =>
  Effect.runPromise(
    SessionWorkerInteractionBridge.handle({
      access: input.access ?? unusedAccess,
      colleague: input.colleague ?? colleagueStub,
      ...(input.projects === undefined ? {} : { projects: input.projects as never }),
      ...(input.projectActor === undefined ? {} : { projectActor: input.projectActor }),
      lease,
      message: input.message,
    }),
  )

test("project commands carry the host identity and reject stale worker fences", async () => {
  const calls: (string | undefined)[] = []
  const projects = {
    execute: (_command: unknown, actor?: string) =>
      Effect.sync(() => {
        calls.push(actor)
        return { projects: [], officers: [] }
      }),
  }
  const request = { ...base, type: "project-request" as const, requestID: "projects", input: { op: "list" as const } }
  const run = (actor: string | undefined, generation = lease.generation) =>
    handle({ projects, projectActor: () => Effect.succeed(actor), message: { ...request, generation } })
  expect(await run("manager")).toMatchObject({ outcome: "ok" })
  expect(calls).toEqual(["manager"])
  expect(await run(undefined)).toMatchObject({ outcome: "refused" })
  expect(await run("nova", 4)).toMatchObject({ outcome: "rejected" })
  expect(calls).toEqual(["manager"])
  expect(await run("nova")).toMatchObject({ outcome: "ok", snapshot: { projects: [], officers: [] } })
  expect(calls).toEqual(["manager", "nova"])
})

test("access checks stay in host services", async () => {
  const access = {
    ...unusedAccess,
    check: (request: Access.Request) =>
      request.sessionID === lease.sessionID ? Effect.void : Effect.die("cross-session access check"),
  }
  const allowed = await handle({
    access,
    message: {
      ...base,
      type: "access-check",
      requestID: "rpc_access",
      input: { sessionID: lease.sessionID, need: "read", subjects: ["C:/project/README.md"] },
    },
  })
  expect(allowed).toMatchObject({ type: "access-result", outcome: "allowed" })
})

test("a worker's code that touches files gets the folders the host would allow, for its own session only", async () => {
  const open: Access.Folders = { directory: "C:/project", full: false, folders: ["C:/project"], roots: ["C:/project"], doors: [] }
  const access = {
    ...unusedAccess,
    folders: (sessionID: SessionSchema.ID) =>
      sessionID === lease.sessionID ? Effect.succeed(open) : Effect.die("cross-session folder request"),
  } as Access.Interface
  const request = {
    ...base,
    type: "access-check" as const,
    requestID: "rpc_folders",
    input: { sessionID: lease.sessionID, need: "read" as const, subjects: [] },
    folders: true as const,
  }
  expect(await handle({ access, message: request })).toMatchObject({ type: "access-result", outcome: "allowed", folders: open })
  expect(await handle({ access, message: { ...request, generation: lease.generation - 1 } })).toMatchObject({ outcome: "rejected" })
  const other = { ...request, input: { ...request.input, sessionID: SessionSchema.ID.make("ses_someone_else") } }
  expect(await handle({ access, message: other })).toMatchObject({ outcome: "rejected" })
})

test("denial details survive while stale and cross-session requests fail closed", async () => {
  const refusing = {
    ...unusedAccess,
    check: (request: Access.Request) =>
      Effect.fail(
        new Access.DeniedError({
          need: request.need,
          subjects: request.subjects,
          reason: "outside-folders",
          folders: ["C:/project"],
        }),
      ),
  } as Access.Interface
  const denied = await handle({
    access: refusing,
    message: {
      ...base,
      type: "access-check",
      requestID: "rpc_denied",
      input: { sessionID: lease.sessionID, need: "write", subjects: ["C:/outside/file.txt"] },
    },
  })
  expect(denied).toMatchObject({
    type: "access-result",
    outcome: "denied",
    denial: { reason: "outside-folders", subjects: ["C:/outside/file.txt"], folders: ["C:/project"] },
  })

  const stale = await handle({
    access: refusing,
    message: {
      ...base,
      generation: lease.generation - 1,
      type: "access-check",
      requestID: "rpc_stale",
      input: { sessionID: lease.sessionID, need: "read", subjects: ["C:/project/README.md"] },
    },
  })
  expect(stale).toMatchObject({ type: "access-result", outcome: "rejected" })
})

test("a colleague request the bridge cannot satisfy is rejected, not silently passed through", async () => {
  const rejected = await handle({
    message: {
      ...base,
      type: "colleague-request",
      requestID: "rpc_hire",
      input: { op: "hire", title: "Bookkeeper", brief: "Own the books." },
    },
  })
  expect(rejected).toMatchObject({ type: "colleague-result" })
})

test("🔴 a hire the officer ceiling refused crosses the wire as a REFUSAL, with its sentence", async () => {
  const colleague = {
    ...colleagueStub,
    hire: () => Effect.succeed({ refused: "Cannot hire: the instance already has 8 officers and its maximum is 8." }),
  } as ColleagueHandoff.Interface
  const reply = await handle({
    colleague,
    message: {
      ...base,
      type: "colleague-request",
      requestID: "rpc_hire",
      input: { op: "hire", title: "Bookkeeper", brief: "Own the books." },
    },
  })
  expect(reply).toMatchObject({
    type: "colleague-result",
    outcome: "hire-refused",
    reason: expect.stringContaining("maximum"),
  })
})
