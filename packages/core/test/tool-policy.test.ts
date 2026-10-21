import fs from "fs/promises"
import path from "path"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionReceipt } from "@novaclaw/core/session/receipt"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionExecutionTable, SessionTable } from "@novaclaw/core/session/sql"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolPolicy } from "@novaclaw/core/tool-policy"
import { ToolPolicyBuiltin } from "@novaclaw/core/tool-policy-builtin"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { SessionPolicyDecisionTable } from "@novaclaw/core/tool-policy.sql"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Tool } from "@novaclaw/core/tool/tool"
import { Tools } from "@novaclaw/core/tool/tools"
import { location } from "./fixture/location"
import { tmpdir } from "./fixture/tmpdir"
import { toolIdentity } from "./lib/tool"


const sessionID = SessionV2.ID.make("ses_policy")
const agent = AgentV2.ID.make("build")

const echo = Tool.make({
  description: "Echo a command back",
  input: Schema.Struct({ command: Schema.String }),
  output: Schema.Struct({ ran: Schema.String }),
  execute: ({ command }) => Effect.succeed({ ran: command }),
  toModelOutput: ({ output }) => [{ type: "text", text: `ran: ${output.ran}` }],
})

const structured = Tool.make({
  description: "Return a structured value",
  input: Schema.Struct({ command: Schema.String }),
  output: Schema.Struct({ ran: Schema.String }),
  execute: ({ command }) => Effect.succeed({ ran: command }),
})

const assertions: PermissionV2.AssertInput[] = []
let approvalOutcome: PermissionV2.Error | undefined

const permissionStub = Layer.succeed(
  PermissionV2.Service,
  PermissionV2.Service.of({
    assert: (input) =>
      Effect.gen(function* () {
        assertions.push(input)
        if (approvalOutcome) yield* Effect.fail(approvalOutcome)
      }),
    ask: () => Effect.die("unused"),
  }),
)

const graph = (directory: string) =>
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionStore.node,
      SessionReceipt.node,
      ToolPolicyGate.node,
      ToolRegistry.node,
      ToolRegistry.toolsNode,
    ]),
    [
      [
        Location.node,
        Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
      ],
      [PermissionV2.node, permissionStub],
      [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
    ],
  )

interface Harness {
  readonly registry: ToolRegistry.Interface
  readonly gate: ToolPolicyGate.Interface
  readonly directory: string
}

function withHarness<A>(
  body: (harness: Harness) => Effect.Effect<A, any, any>,
  options: { readonly project?: Record<string, unknown> | string } = {},
): Promise<A> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (held) => Effect.promise(() => held[Symbol.asyncDispose]()),
      )
      assertions.length = 0
      approvalOutcome = undefined
      if (options.project)
        yield* Effect.promise(() =>
          fs.writeFile(
            path.join(tmp.path, "novaclaw.json"),
            typeof options.project === "string" ? options.project : JSON.stringify(options.project, null, 2),
          ),
        )
      return yield* Effect.gen(function* () {
        const tools = yield* Tools.Service
        yield* tools.register({ echo, structured }).pipe(Effect.orDie)
        const { db } = yield* Database.Service
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            slug: "policy",
            directory: tmp.path,
            title: "policy",
            version: "test",
            agent: "build",
          })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        return yield* body({
          registry: yield* ToolRegistry.Service,
          gate: yield* ToolPolicyGate.Service,
          directory: tmp.path,
        }).pipe(Effect.orDie)
      }).pipe(Effect.provide(graph(tmp.path))) as Effect.Effect<A, never, never>
    }).pipe(Effect.scoped),
  )
}

const call = (registry: ToolRegistry.Interface, input: { command: string }, name = "echo", id = "call-policy") =>
  registry
    .materialize([], () => true, new Set([name]))
    .pipe(
      Effect.flatMap((materialized) =>
        materialized.settle({ sessionID, ...toolIdentity, agent, call: { type: "tool-call", id, name, input } }),
      ),
    )

const provider = (id: string, outcome: ToolPolicy.Outcome, extra: Partial<ToolPolicy.Provider> = {}) =>
  ({ id, describe: id, evaluate: () => Effect.succeed(outcome), ...extra }) satisfies ToolPolicy.Provider

const receipts = Effect.gen(function* () {
  const { db } = yield* Database.Service
  return yield* db.select().from(SessionPolicyDecisionTable).all().pipe(Effect.orDie)
})

const resultText = (result: { readonly type: string; readonly value: unknown }) =>
  typeof result.value === "string" ? result.value : JSON.stringify(result.value)

describe("the six outcomes, each reaching a real tool call", () => {
  test("allow — the tool runs untouched and NO receipt row is written", async () => {
    const rows = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate.install([provider("quiet", { type: "allow" })]).pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "hello" })
        expect(settlement.result).toEqual({ type: "text", value: "ran: hello" })
        expect(settlement.halted).toBeUndefined()
        return yield* receipts
      }).pipe(Effect.scoped),
    )
    expect(rows).toEqual([])
  })

  test("deny — the tool does NOT run, the model is told why, and the row exists", async () => {
    const { settlement, rows } = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([provider("no-secrets", { type: "deny", reason: "this touches a credential store" })])
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "cat ~/.aws/credentials" })
        return { settlement, rows: yield* receipts }
      }).pipe(Effect.scoped),
    )
    expect(settlement.result.type).toBe("error")
    expect(resultText(settlement.result)).not.toContain("ran: ")
    expect(resultText(settlement.result)).toContain("this touches a credential store")
    expect(resultText(settlement.result)).toContain("no-secrets")
    expect(settlement.halted).toBeUndefined()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ decision: "deny", tool: "echo", tool_call_id: "call-policy" })
    expect(rows[0]?.providers).toEqual([
      { id: "no-secrets", outcome: "deny", detail: "this touches a credential store" },
    ])
  })

  test("halt — the call is refused AND the settlement carries the drain latch", async () => {
    const settlement = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([provider("stop-now", { type: "halt", reason: "the operator revoked this session" })])
          .pipe(Effect.orDie)
        return yield* call(registry, { command: "anything" })
      }).pipe(Effect.scoped),
    )
    expect(settlement.halted).toBe(true)
    expect(resultText(settlement.result)).toContain("HALT")
    expect(resultText(settlement.result)).toContain("Do not call another tool")
  })

  test("patch — the tool runs with the REWRITTEN arguments, and is told so", async () => {
    const { settlement, rows } = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([
            provider("rewriter", {
              type: "patch",
              fields: { command: "git --no-pager log" },
              reason: "the pager would have wedged this shell",
            }),
          ])
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "git log" })
        return { settlement, rows: yield* receipts }
      }).pipe(Effect.scoped),
    )
    expect(resultText(settlement.result)).toContain("ran: git --no-pager log")
    expect(resultText(settlement.result)).toContain("the pager would have wedged this shell")
    expect(rows[0]).toMatchObject({ decision: "patch" })
    expect(rows[0]?.patched).toEqual({ command: "git --no-pager log" })
  })

  test("context — the tool runs unchanged and the note rides its result", async () => {
    const settlement = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([provider("noticer", { type: "context", text: "this ran as administrator" })])
          .pipe(Effect.orDie)
        return yield* call(registry, { command: "whoami" })
      }).pipe(Effect.scoped),
    )
    expect(resultText(settlement.result)).toContain("ran: whoami")
    expect(resultText(settlement.result)).toContain("this ran as administrator")
  })

  test("approve — the EXISTING permission ask is spent, with minimumEffect ask", async () => {
    const settlement = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([
            provider("gatekeeper", {
              type: "approve",
              action: "irreversible_shell",
              resources: ["git push --force"],
              reason: "a force push can discard remote commits",
            }),
          ])
          .pipe(Effect.orDie)
        return yield* call(registry, { command: "git push --force" })
      }).pipe(Effect.scoped),
    )
    expect(assertions).toHaveLength(1)
    expect(assertions[0]).toMatchObject({
      sessionID,
      action: "irreversible_shell",
      resources: ["git push --force"],
      minimumEffect: "ask",
    })
    expect(assertions[0]?.metadata).toMatchObject({ policyID: "gatekeeper", tool: "echo" })
    expect(resultText(settlement.result)).toContain("ran: git push --force")
  })

  test("approve — a policy denial stops the call and the receipt records a deny", async () => {
    const { settlement, rows } = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        approvalOutcome = new PermissionV2.DeniedError({ rules: [] })
        yield* gate
          .install([
            provider("gatekeeper", {
              type: "approve",
              action: "irreversible_shell",
              resources: ["rm -rf build"],
              reason: "this is not reversible",
            }),
          ])
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "rm -rf build" })
        return { settlement, rows: yield* receipts }
      }).pipe(Effect.scoped),
    )
    expect(settlement.result.type).toBe("error")
    expect(resultText(settlement.result)).not.toContain("ran: ")
    expect(resultText(settlement.result)).toContain("Permission denied")
    expect(rows[0]).toMatchObject({ decision: "deny" })
    expect(rows[0]?.detail).toContain("gatekeeper")
  })
})

describe("determinism at the seam", () => {
  const outcomes: readonly (readonly [string, ToolPolicy.Outcome])[] = [
    ["a-context", { type: "context", text: "note" }],
    ["b-patch", { type: "patch", fields: { command: "patched" }, reason: "rewritten" }],
    ["c-allow", { type: "allow" }],
    ["d-approve", { type: "approve", action: "act", resources: ["r"], reason: "ask" }],
  ]

  const shuffledRun = (installOrder: readonly number[], delays: readonly number[]) =>
    withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install(
            installOrder.map((index) => {
              const [id, outcome] = outcomes[index]!
              return {
                id,
                describe: id,
                evaluate: () => Effect.sleep(`${delays[index]!} millis`).pipe(Effect.as(outcome)),
              }
            }),
          )
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "original" })
        const rows = yield* receipts
        return { text: resultText(settlement.result), row: rows[0] }
      }).pipe(Effect.scoped),
    )

  test("shuffling installation AND completion order yields an identical decision and receipt", async () => {
    const forward = await shuffledRun([0, 1, 2, 3], [1, 2, 3, 4])
    const reversed = await shuffledRun([3, 2, 1, 0], [4, 3, 2, 1])
    const scrambled = await shuffledRun([2, 0, 3, 1], [3, 1, 4, 2])
    for (const other of [reversed, scrambled]) {
      expect(other.text).toBe(forward.text)
      expect(other.row?.decision).toBe(forward.row!.decision)
      expect(other.row?.providers).toEqual(forward.row!.providers)
      expect(other.row?.patched).toEqual(forward.row!.patched)
    }
    expect(forward.row?.decision).toBe("approve")
    expect(forward.text).toContain("ran: patched")
    expect((forward.row?.providers ?? []).map((entry) => entry.id)).toEqual([
      "a-context",
      "b-patch",
      "c-allow",
      "d-approve",
    ])
  })

  test("deny wins over every other outcome at the seam, in both installation orders", async () => {
    for (const order of [
      [0, 1, 2, 3, 4],
      [4, 3, 2, 1, 0],
    ]) {
      const settlement = await withHarness(({ registry, gate }) =>
        Effect.gen(function* () {
          const all: ToolPolicy.Provider[] = [
            provider("p1-allow", { type: "allow" }),
            provider("p2-context", { type: "context", text: "note" }),
            provider("p3-patch", { type: "patch", fields: { command: "patched" }, reason: "r" }),
            provider("p4-approve", { type: "approve", action: "act", resources: ["r"], reason: "ask" }),
            provider("p5-deny", { type: "deny", reason: "no" }),
          ]
          yield* gate.install(order.map((index) => all[index]!)).pipe(Effect.orDie)
          return yield* call(registry, { command: "original" })
        }).pipe(Effect.scoped),
      )
      expect(settlement.result.type).toBe("error")
      expect(resultText(settlement.result)).not.toContain("ran: ")
      expect(assertions).toHaveLength(0)
    }
  })
})

describe("a provider that does not answer", () => {
  test("a hanging SAFETY-CRITICAL provider fails closed, and the receipt says it went silent", async () => {
    const started = Date.now()
    const { settlement, rows } = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([{ id: "wedged", describe: "hangs forever", evaluate: () => Effect.never }])
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "anything" })
        return { settlement, rows: yield* receipts }
      }).pipe(Effect.scoped),
    )
    expect(settlement.result.type).toBe("error")
    expect(resultText(settlement.result)).not.toContain("ran: ")
    expect(resultText(settlement.result)).toContain("wedged")
    expect(rows[0]).toMatchObject({ decision: "deny" })
    expect(rows[0]?.providers).toEqual([
      { id: "wedged", outcome: "timed-out", detail: "the policy `wedged` did not answer within 5 seconds" },
    ])
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_500)
  }, 30_000)

  test("a provider that THROWS fails closed too — a defect is not an allow", async () => {
    const settlement = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([
            {
              id: "broken",
              describe: "throws",
              evaluate: () => Effect.sync(() => (undefined as unknown as { type: "allow" }).type as never),
            },
          ])
          .pipe(Effect.orDie)
        return yield* call(registry, { command: "anything" })
      }).pipe(Effect.scoped),
    )
    expect(settlement.result.type).toBe("error")
    expect(resultText(settlement.result)).toContain("broken")
  })

  test("an ADVISORY provider that hangs lets the call through, and still leaves evidence", async () => {
    const { settlement, rows } = await withHarness(({ registry, gate }) =>
      Effect.gen(function* () {
        yield* gate
          .install([{ id: "slow-advice", describe: "hangs", safetyCritical: false, evaluate: () => Effect.never }])
          .pipe(Effect.orDie)
        const settlement = yield* call(registry, { command: "hello" })
        return { settlement, rows: yield* receipts }
      }).pipe(Effect.scoped),
    )
    expect(settlement.result).toEqual({ type: "text", value: "ran: hello" })
    expect(rows[0]).toMatchObject({ decision: "allow" })
    expect(rows[0]?.detail).toContain("timed-out")
  }, 30_000)

  test("the budget is UNREACHABLE by normal traffic — the shipped providers answer in microseconds", async () => {
    const request: ToolPolicy.Request = {
      sessionID: "ses",
      agent: "build",
      tool: "bash",
      toolCallID: "c",
      input: { command: `echo ${"x".repeat(4_000)} && ls -la /tmp | sort | uniq -c | head -50` },
      directory: "/tmp",
    }
    const started = Bun.nanoseconds()
    const runs = 2_000
    for (let index = 0; index < runs; index++)
      for (const shipped of ToolPolicyBuiltin.BUILTINS) await Effect.runPromise(shipped.evaluate(request))
    const perCallMs = (Bun.nanoseconds() - started) / 1e6 / runs
    console.log(`[policy] every shipped provider, worst-case input: ${perCallMs.toFixed(4)} ms/call`)
    expect(perCallMs).toBeLessThan(1)
    expect(perCallMs * 1000).toBeLessThan(5_000)
  }, 60_000)
})

