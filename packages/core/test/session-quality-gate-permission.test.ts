import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"


const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionStore.node,
      AgentV2.node,
      PermissionV2.node,
    ]),
    [[Location.node, current]],
  ),
)

const COMMAND = "bun run typecheck"

const session = (id: string, permissionMode: "plan" | "ask" | "bypass" | "yolo") =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({
        id: SessionV2.ID.make(id),
        slug: id,
        directory: "/project",
        title: id,
        version: "test",
        agent: "test",
        permission_mode: permissionMode,
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    const agents = yield* AgentV2.Service
    yield* agents.transform((editor) =>
      editor.update(AgentV2.ID.make("test"), (agent) => {
        agent.permissions = [...PermissionV2.AMBIENT_SAFE_BASELINE]
      }),
    )
    return SessionV2.ID.make(id)
  })

const verdict = (sessionID: SessionV2.ID) =>
  PermissionV2.Service.use((service) =>
    service.ask({ action: "bash", resources: [COMMAND], save: [COMMAND], sessionID }),
  )

describe("the quality gate's command is spent as `bash`", () => {
  it.effect("`plan` — which promises read-only — DENIES it", () =>
    Effect.gen(function* () {
      expect(yield* verdict(yield* session("ses_plan", "plan"))).toMatchObject({ effect: "deny" })
    }),
  )

  it.effect("NEGATIVE CONTROL: the shipped `bypass` default still ALLOWS it, with no card", () =>
    Effect.gen(function* () {
      expect(yield* verdict(yield* session("ses_bypass", "bypass"))).toMatchObject({ effect: "allow" })
    }),
  )

  it.effect("`ask` REFUSES — the mode overlay is a refusal, not a quietable gate", () =>
    Effect.gen(function* () {
      expect(yield* verdict(yield* session("ses_ask", "ask"))).toMatchObject({ effect: "deny" })
    }),
  )
})

const runnerPath = path.join(
  path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "src"),
  "session",
  "runner",
  "llm.ts",
)

const codeOnly = (text: string) =>
  text
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim()
      return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*")
    })
    .join("\n")

const gateOrder = (text: string): "guarded" | "spawns first" | "no assert" | "no spawn" => {
  const fn = text.slice(text.indexOf("const runQualityCheck"))
  const assertAt = fn.indexOf('action: "bash"')
  const spawnAt = fn.indexOf("appProcess")
  if (spawnAt < 0) return "no spawn"
  if (assertAt < 0) return "no assert"
  return assertAt < spawnAt ? "guarded" : "spawns first"
}

describe("runner/llm.ts actually spends the verdict", () => {
  const source = codeOnly(readFileSync(runnerPath, "utf8"))
  const wired = (fragment: string, why: string) => expect(source.includes(fragment), why).toBe(true)

  test("the ratchet's own reader still sees the runner", () => {
    expect(source.length, "runner source read empty — the ratchet is broken").toBeGreaterThan(30_000)
    wired("runQualityCheck", "the quality gate has left this file — this ratchet is aimed at the wrong one")
  })

  test("the command is asserted as `bash`, carrying the command string as its resource", () => {
    wired(
      'permission\n        .assert({ action: "bash", resources: [check.command], save: [check.command], sessionID })',
      "runQualityCheck no longer asserts `bash` on the command it is about to run",
    )
  })

  test("the assert comes BEFORE the process spawn, not beside it", () => {
    expect(gateOrder(source)).toBe("guarded")
  })

  test("the order reader actually bites (negative control)", () => {
    const spawn = "const runQualityCheck = () => {\n  appProcess.run(command)\n"
    expect(gateOrder(`${spawn}  permission.assert({ action: "bash" })\n}`)).toBe("spawns first")
    expect(gateOrder(`${spawn}}`)).toBe("no assert")
  })

  test("a refusal is reported as a refusal, never as a broken check", () => {
    wired("session.quality.check.refused", "a denied quality check must have its own honest log event")
  })

  test("every outcome branch records durable evidence, not just a log line", () => {
    wired("SessionQualityCheck.record", "the runner no longer writes the durable quality-check row")
    for (const outcome of ["refused", "passed", "failed"])
      wired(`evidence("${outcome}"`, `the ${outcome} branch stopped recording evidence`)
    expect(source.split("evidence(").length - 1).toBeGreaterThanOrEqual(3)
  })

  test("the evidence write cannot break the drain it is bookkeeping for", () => {
    expect(
      /evidence = \([\s\S]{0,900}?Effect\.catchCause/.test(source),
      "the durable write is no longer wrapped — a failed insert can now fail the drain",
    ).toBe(true)
  })
})
