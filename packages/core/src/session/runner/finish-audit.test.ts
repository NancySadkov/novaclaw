import { describe, expect, test } from "bun:test"
import { FinishAudit } from "./finish-audit"
import { SessionMessage } from "../message"
import { ProviderV2 } from "../../provider"
import { ModelV2 } from "../../model"
import { DateTime } from "effect"

const user = (text: string): SessionMessage.Message => ({
  id: SessionMessage.ID.create(),
  type: "user",
  text,
  time: { created: DateTime.makeUnsafe(Date.now()) },
})

const assistant = (content: SessionMessage.Assistant["content"]): SessionMessage.Message => ({
  id: SessionMessage.ID.create(),
  type: "assistant",
  agent: "test",
  model: { providerID: ProviderV2.ID.make("test"), id: ModelV2.ID.make("test") },
  content,
  time: { created: DateTime.makeUnsafe(Date.now()), completed: DateTime.makeUnsafe(Date.now()) },
})

const exitPart = (input: unknown, status: "completed" | "error" = "completed") =>
  ({
    type: "tool",
    id: "exit-call",
    name: "exit",
    state:
      status === "completed"
        ? { status, input, content: [{ type: "text", text: "reviewing" }], structured: { completed: false } }
        : { status, input, error: { name: "ToolFailure", message: "failed" } },
  }) as unknown as SessionMessage.Assistant["content"][number]

const request = (result: string): FinishAudit.ExitRequest => ({
  messageID: SessionMessage.ID.make("msg_exit"),
  result,
})

describe("exit completion audit", () => {
  test("finds only a successfully executed exit on the newest assistant turn", () => {
    const first = assistant([exitPart({ result: "done" })])
    expect(FinishAudit.exitRequest([user("work"), first])).toEqual({ messageID: first.id, result: "done" })
    const encoded = assistant([exitPart(JSON.stringify({ result: "encoded" }))])
    expect(FinishAudit.exitRequest([encoded])).toEqual({ messageID: encoded.id, result: "encoded" })
    expect(FinishAudit.exitRequest([assistant([exitPart({ result: "no" }, "error")])])).toBeUndefined()
    expect(
      FinishAudit.exitRequest([
        assistant([exitPart({ result: "old" })]),
        assistant([{ type: "text", id: "t", text: "new" }]),
      ]),
    ).toBeUndefined()
  })

  test("🔴 an unattended officer's durable goal is stated in the instruction", () => {
    const goal = "Rebuild every `TODO: reconstruct from 0x` function in src/HAMMER"
    const question = FinishAudit.prompt(request("sub_1DE50 landed on main; Blocker 4 remains"), goal)
    expect(question).toContain("durable goal is fully achieved")
    expect(question).toContain(goal)
    expect(question).toContain("sub_1DE50 landed on main")
    expect(question).not.toContain("assigned work shown above is actually complete")
  })

  test("a goal-less session asks the assigned-work question, and still names the exit result", () => {
    const question = FinishAudit.prompt(request("page built"))
    expect(question).toContain("assigned work shown above is actually complete")
    expect(question).not.toContain("durable goal")
    expect(question).toContain("page built")
  })

  test("an empty exit result is named rather than left as a blank", () => {
    expect(FinishAudit.prompt(request(""))).toContain("(empty result)")
  })

  test("the verdict demand is on the LAST line, which is where the parser looks", () => {
    for (const question of [FinishAudit.prompt(request("done")), FinishAudit.prompt(request("done"), "Ship it")]) {
      expect(question.trimEnd().endsWith("completion is uncertain.")).toBe(true)
      expect(question).toContain("Answer YES or NO on your last line")
      expect(question).toContain("You have requested exit with this result:")
    }
  })

  test("accepts only an affirmative audit", () => {
    expect(FinishAudit.verdict("YES")).toBe("yes")
  })

  test("the sole completion steer is grounded in a rejected exit", () => {
    expect(FinishAudit.verdict("No — one check remains")).toBe("no")
    expect(FinishAudit.CONTINUE_NUDGE).toContain("exit request was reviewed")
    expect(FinishAudit.CONTINUE_NUDGE).toContain("Continue now")
    expect(FinishAudit.CONTINUE_NUDGE).toContain("one concrete")
  })

  test("an unusable judge reply is not mistaken for completion", () => {
    expect(FinishAudit.verdict(" ")).toBe("unknown")
    expect(FinishAudit.verdict("perhaps")).toBe("unknown")
  })
})
