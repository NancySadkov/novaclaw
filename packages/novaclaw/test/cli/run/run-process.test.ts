import { describe, expect } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { Effect } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { reply } from "../../lib/llm-server"
import { cliIt } from "../../lib/cli-process"
import { testProviderConfig } from "../../lib/test-provider"

describe("novaclaw run (non-interactive subprocess)", () => {
  cliIt.concurrent(
    "refuses options whose scope would otherwise be silently ignored",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const variant = yield* novaclaw.spawn(["run", "--variant", "high", "hello"])
        novaclaw.expectExit(variant, 2)
        expect(variant.stderr).toContain("--variant requires --model")

        const auth = yield* novaclaw.spawn(["run", "--username", "someone", "hello"])
        novaclaw.expectExit(auth, 2)
        expect(auth.stderr).toContain("apply only with --attach")

        const port = yield* novaclaw.spawn(["run", "--port", "4096", "hello"])
        expect(port.exitCode).not.toBe(0)
        expect(port.stderr).not.toContain("--port")

        const query = yield* novaclaw.spawn(["debug", "rg", "files", "--query", "foo"])
        expect(query.exitCode).not.toBe(0)
        expect(query.stderr).not.toContain("--query")
      }),
    30_000,
  )

  cliIt.concurrent(
    "exits 0 and writes the response to stdout on a successful prompt",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("hello from the test llm")
        const result = yield* novaclaw.run("say hi")
        novaclaw.expectExit(result, 0)
        expect(result.stdout).toBe("hello from the test llm\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "resumes a session from its stored directory and receives its completion events",
    ({ home, llm, novaclaw }) =>
      Effect.gen(function* () {
        const located = path.join(home, "located-project")
        const database = path.join(home, "located-session.db")
        yield* Effect.promise(() => fs.mkdir(located, { recursive: true }))

        yield* llm.text("first located reply")
        const first = yield* novaclaw.run("first", {
          format: "json",
          env: { NOVACLAW_DB: database },
          extraArgs: ["--dir", located],
        })
        novaclaw.expectExit(first, 0)
        const sessionID = String(novaclaw.parseJsonEvents(first.stdout)[0]?.sessionID)

        yield* llm.text("resumed located reply")
        const resumed = yield* novaclaw.run("second", {
          format: "json",
          timeoutMs: 30_000,
          env: { NOVACLAW_DB: database },
          extraArgs: ["--session", sessionID],
        })

        novaclaw.expectExit(resumed, 0)
        expect(resumed.durationMs).toBeLessThan(30_000)
        expect(novaclaw.parseJsonEvents(resumed.stdout)).toContainEqual(
          expect.objectContaining({ type: "text", sessionID, text: "resumed located reply" }),
        )
      }),
    60_000,
  )

  cliIt.concurrent(
    "runs each one-shot task as the named colleague instead of silently falling back to Nova",
    ({ home, llm, novaclaw }) =>
      Effect.gen(function* () {
        const database = path.join(home, "named-agent.db")
        const agent = "audit-colleague"
        const config = JSON.stringify({
          ...testProviderConfig(llm.url),
          agents: {
            [agent]: {
              name: "Audit Colleague",
              description: "Read-only audit fixture",
              mode: "primary",
              model: "test/test-model",
              memory: "none",
              directory: home,
            },
          },
        })
        const env = { NOVACLAW_DB: database, NOVACLAW_CONFIG_CONTENT: config }

        yield* llm.text("first colleague reply")
        const first = yield* novaclaw.run("first", { agent, format: "json", env })
        novaclaw.expectExit(first, 0)
        const firstEvents = novaclaw.parseJsonEvents(first.stdout)
        const firstSessionID = String(firstEvents[0]?.sessionID)
        expect(firstEvents[0]).toEqual(
          expect.objectContaining({ type: "step_start", step: expect.objectContaining({ agent }) }),
        )
        const db = new BunSqlite(database, { readonly: true })
        const firstRow = db
          .query("SELECT parent_id FROM session WHERE id = ?")
          .get(firstSessionID) as { parent_id: string | null } | null
        const parentRow = firstRow?.parent_id
          ? (db.query("SELECT agent FROM session WHERE id = ?").get(firstRow.parent_id) as {
              agent: string | null
            } | null)
          : null
        db.close()
        expect(firstRow?.parent_id).toBeTruthy()
        expect(parentRow?.agent).toBe(agent)

        yield* llm.text("second colleague reply")
        const second = yield* novaclaw.run("second", { agent, format: "json", env })
        novaclaw.expectExit(second, 0)
        const secondEvents = novaclaw.parseJsonEvents(second.stdout)
        expect(secondEvents[0]).toEqual(
          expect.objectContaining({
            type: "step_start",
            step: expect.objectContaining({ agent }),
          }),
        )
        expect(secondEvents[0]?.sessionID).not.toBe(firstSessionID)
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints each completed text part in order around a tool continuation",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("  before tool  ").tool("bash", {
            command: "printf tool-output",
            title: "Print deterministic output",
          }),
        )
        yield* llm.text("  after tool  ")

        const result = yield* novaclaw.run("use a tool")

        novaclaw.expectExit(result, 0)
        expect(result.stdout).toBe("before tool\nafter tool\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "prints reasoning before text only with --thinking",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.reason("  considering  ", { text: "  answer  " })
        const thinking = yield* novaclaw.run("think", { extraArgs: ["--thinking"] })
        novaclaw.expectExit(thinking, 0)
        expect(thinking.stdout).toBe("Thinking: considering\nanswer\n")

        yield* llm.reason("hidden", { text: "visible" })
        const plain = yield* novaclaw.run("think again")
        novaclaw.expectExit(plain, 0)
        expect(plain.stdout).toBe("visible\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "exits nonzero promptly when the model is unknown (regression for #27371)",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const result = yield* novaclaw.run("say hi", {
          model: "test/nonexistent-model",
          timeoutMs: 30_000,
        })
        expect(result.outputDiscarded ?? false, "the child was KILLED — the unknown model path hung").toBe(false)
        expect(result.exitCode).not.toBe(0)
      }),
    60_000,
  )

  cliIt.concurrent(
    "unknown stream finish preserves partial output, reconnects, and exits 0",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial response").tool("bash", {
            command: "printf tool",
            title: "Print deterministic output",
          }),
        )
        yield* llm.fail("upstream provider exploded mid-stream")
        const result = yield* novaclaw.run("trigger midstream error", { timeoutMs: 50_000 })
        novaclaw.expectExit(result, 0, "unknown-finish recovery")
        expect(result.stdout).toBe("partial response\nok\n")
        expect(result.stderr).not.toContain("upstream provider exploded mid-stream")
      }),
    60_000,
  )

  cliIt.concurrent(
    "completes with a message argument while a silent stdin pipe stays open",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("survived the open pipe")
        const handle = yield* novaclaw.startRun("say hi", { stdin: "held-open-pipe" })
        const result = yield* handle.result
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toBe("survived the open pipe\n")
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json emits parseable line-delimited JSON to stdout",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("structured output")
        const result = yield* novaclaw.run("say hi", { format: "json" })
        novaclaw.expectExit(result, 0)

        const events = novaclaw.parseJsonEvents(result.stdout)
        expect(events.length).toBeGreaterThan(0)
        for (const evt of events) {
          expect(typeof evt.type).toBe("string")
          expect(typeof evt.sessionID).toBe("string")
        }
        expect(events.map((event) => event.type)).toEqual(["step_start", "text", "step_finish"])
        expect(events.map(({ timestamp: _, sessionID: __, ...event }) => event)).toEqual([
          {
            type: "step_start",
            step: expect.objectContaining({ agent: expect.any(String), model: expect.any(Object) }),
          },
          { type: "text", text: "structured output" },
          { type: "step_finish", step: expect.objectContaining({ finish: expect.any(String) }) },
        ])
        expect(result.stdout.endsWith("\n")).toBe(true)
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.length > 0),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json emits a pure error record for a rejected prompt request",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const result = yield* novaclaw.run("use an unknown model", {
          model: "test/nonexistent-model",
          format: "json",
        })

        expect(result.exitCode).not.toBe(0)
        const events = novaclaw.parseJsonEvents(result.stdout)
        expect(events.map((event) => event.type)).toEqual(["error"])
        expect(events[0]).toEqual({
          type: "error",
          timestamp: expect.any(Number),
          sessionID: expect.any(String),
          error: expect.any(Object),
        })
        expect(result.stdout.split("\n").filter(Boolean)).toHaveLength(1)
      }),
    30_000,
  )

  cliIt.concurrent(
    "--format json preserves reasoning, tool, and continuation ordering",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().reason("reasoning").text("before").tool("bash", {
            command: "printf tool",
            title: "Print deterministic output",
          }),
        )
        yield* llm.text("after")

        const result = yield* novaclaw.run("exercise json records", {
          format: "json",
          extraArgs: ["--thinking"],
        })

        expect(result.exitCode).toBe(0)
        const events = novaclaw.parseJsonEvents(result.stdout)
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "reasoning",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events.find((event) => event.type === "reasoning")?.text).toBe("reasoning")
        expect(events.find((event) => event.type === "tool_use")).toEqual(
          expect.objectContaining({
            tool: "bash",
            callID: expect.any(String),
            input: expect.objectContaining({ command: "printf tool" }),
            output: expect.any(String),
          }),
        )
        expect(
          result.stdout
            .split("\n")
            .slice(0, -1)
            .every((line) => line.startsWith("{")),
        ).toBe(true)
      }),
    60_000,
  )

  cliIt.concurrent(
    "--format json records partial output and recovery for an unknown stream finish",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.push(
          reply().text("partial json").tool("bash", {
            command: "printf tool",
            title: "Print deterministic output",
          }),
        )
        yield* llm.fail("provider failed")
        const result = yield* novaclaw.run("fail after output", { format: "json" })

        const events = novaclaw.parseJsonEvents(result.stdout)
        expect(result.exitCode).toBe(0)
        expect(events.map((event) => event.type)).toEqual([
          "step_start",
          "text",
          "tool_use",
          "step_finish",
          "step_start",
          "text",
          "step_finish",
        ])
        expect(events[1]?.text).toBe("partial json")
        expect(events[5]?.text).toBe("ok")
        expect(events.at(-1)?.step).toEqual(expect.objectContaining({ finish: expect.any(String) }))
      }),
    60_000,
  )

  cliIt.concurrent(
    "denies a requested permission; the removed dangerous flag REFUSES; an explicit deny holds",
    ({ home, llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.tool("define_tool", {
          name: "denied-probe",
          description: "Permission test probe",
          manual: "No-op permission test recipe.",
        })
        yield* llm.text("continued after rejection")
        const denied = yield* novaclaw.run("request permission")
        novaclaw.expectExit(denied, 0)
        expect(denied.stdout).toContain("continued after rejection")

        yield* llm.reset
        yield* llm.tool("define_tool", {
          name: "allowed-probe",
          description: "Permission test probe",
          manual: "No-op permission test recipe.",
        })
        yield* llm.text("continued after approval")
        const allowed = yield* novaclaw.run("request permission", {
          extraArgs: ["--dangerously-skip-permissions"],
        })
        novaclaw.expectExit(allowed, 2)
        expect(allowed.stderr).toContain("has been removed")
        expect(allowed.stderr).toContain("--agent")

        yield* llm.reset
        yield* llm.tool("bash", { command: "touch explicitly-denied", title: "Create a denied marker" })
        yield* llm.text("continued after explicit denial")
        const explicitlyDenied = yield* novaclaw.run("request denied permission", {
          permission: { bash: "deny" },
        })
        novaclaw.expectExit(explicitlyDenied, 0)
        expect(explicitlyDenied.stdout).toContain("continued after explicit denial")
        expect(yield* Effect.promise(() => Bun.file(`${home}/explicitly-denied`).exists())).toBe(false)
      }),
    60_000,
  )

  cliIt.concurrent(
    "attach mode sends client-local file contents without a shared path",
    ({ home, llm, novaclaw }) =>
      Effect.gen(function* () {
        const source = `${home}/client-only.txt`
        const sentinel = "client-only attachment sentinel"
        yield* Effect.promise(() => Bun.write(source, sentinel))
        yield* llm.text("attachment received")
        const server = yield* novaclaw.serve()

        const result = yield* novaclaw.run("read the attachment", {
          extraArgs: ["--attach", server.url, `--file=${source}`, "--"],
        })

        novaclaw.expectExit(result, 0)
        const input = JSON.stringify(yield* llm.inputs)
        expect(input).toContain(sentinel)
        expect(input).not.toContain(`file://${source}`)
      }),
    60_000,
  )

  cliIt.concurrent(
    "attach mode rejects local directories before prompt admission",
    ({ home, novaclaw }) =>
      Effect.gen(function* () {
        const result = yield* novaclaw.run("read the directory", {
          extraArgs: ["--attach", "http://127.0.0.1:1", `--file=${home}`, "--"],
        })

        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("Cannot attach local directory without a shared filesystem")
      }),
    30_000,
  )

  cliIt.concurrent(
    "🔴 a session created elsewhere is resumed by ID across processes, in its own directory",
    ({ home, llm, novaclaw }) =>
      Effect.gen(function* () {
        const elsewhere = path.join(home, "elsewhere")
        yield* Effect.promise(() => fs.mkdir(elsewhere, { recursive: true }))
        const env = { NOVACLAW_DB: path.join(home, "nc-cs-001.db") }

        yield* llm.text("created over there")
        const first = yield* novaclaw.run("start here", {
          format: "json",
          env,
          timeoutMs: 90_000,
          extraArgs: ["--dir", elsewhere],
        })
        novaclaw.expectExit(first, 0)
        const sessionID = novaclaw.parseJsonEvents(first.stdout)[0]?.sessionID
        expect(typeof sessionID).toBe("string")

        yield* llm.text("resumed over there")
        const second = yield* novaclaw.run("continue", {
          format: "json",
          env,
          timeoutMs: 90_000,
          extraArgs: ["--session", String(sessionID)],
        })
        novaclaw.expectExit(second, 0)

        const events = novaclaw.parseJsonEvents(second.stdout)
        expect(events.every((event) => event.sessionID === sessionID)).toBe(true)
        expect(events.map((event) => event.type)).toContain("text")
      }),
    120_000,
  )

  // (Removed) A SIGINT-interrupt case used to live here but hung the runner from-source:
  // Bun-on-Windows can't deliver SIGINT to a child bun process, so `run.interrupt()` never
  // settled. The non-interactive `run` path is covered by the cases above; don't re-add it.
})
