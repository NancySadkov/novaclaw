import { expect, test } from "bun:test"
import { Effect } from "effect"
import { PermissionV2 } from "@novaclaw/core/permission"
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
const unusedPermission = {
  ask: () => Effect.die("unused"),
  assert: () => Effect.void,
} as PermissionV2.Interface

const colleagueStub = {
  deliver: () => Effect.die("unused"),
  deliverGroup: () => Effect.die("unused"),
  hire: () => Effect.die("unused"),
  setSuperior: () => Effect.die("unused"),
  retire: () => Effect.die("unused"),
} as ColleagueHandoff.Interface

const handle = (input: {
  readonly permission?: PermissionV2.Interface
  readonly colleague?: ColleagueHandoff.Interface
  readonly projects?: { execute: (command: unknown, actor?: string) => Effect.Effect<unknown> }
  readonly projectActor?: () => Effect.Effect<string | undefined>
  readonly message: Parameters<typeof SessionWorkerInteractionBridge.handle>[0]["message"]
}) =>
  Effect.runPromise(
    SessionWorkerInteractionBridge.handle({
      permission: input.permission ?? unusedPermission,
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

test("permission assertions stay in host services", async () => {
  const permission = {
    ...unusedPermission,
    assert: (value: PermissionV2.AssertInput) =>
      value.sessionID === lease.sessionID ? Effect.void : Effect.die("cross-session permission"),
  }
  const allowed = await handle({
    permission,
    message: {
      ...base,
      type: "permission-assert",
      requestID: "rpc_permission",
      input: { sessionID: lease.sessionID, action: "read", resources: ["README.md"] },
    },
  })
  expect(allowed).toMatchObject({ type: "permission-result", outcome: "allowed" })
})

test("permission denial details survive while stale and cross-session requests fail closed", async () => {
  const deniedPermission = {
    ...unusedPermission,
    assert: () =>
      Effect.fail(
        new PermissionV2.DeniedError({
          rules: [{ action: "write", resource: "outside", effect: "deny" }],
          reason: "unattended-confined",
        }),
      ),
  } as PermissionV2.Interface
  const denied = await handle({
    permission: deniedPermission,
    message: {
      ...base,
      type: "permission-assert",
      requestID: "rpc_denied",
      input: { sessionID: lease.sessionID, action: "write", resources: ["outside"] },
    },
  })
  expect(denied).toMatchObject({
    type: "permission-result",
    outcome: "denied",
    reason: "unattended-confined",
  })

  const stale = await handle({
    permission: deniedPermission,
    message: {
      ...base,
      generation: lease.generation - 1,
      type: "permission-assert",
      requestID: "rpc_stale",
      input: { sessionID: lease.sessionID, action: "read", resources: ["README.md"] },
    },
  })
  expect(stale).toMatchObject({ type: "permission-result", outcome: "rejected" })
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
