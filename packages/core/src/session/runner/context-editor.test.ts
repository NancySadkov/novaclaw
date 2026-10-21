import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { Message } from "@novaclaw/llm"
import { ContextEditor } from "./context-editor"
import { SessionTodo } from "../todo"

const runnerSource = () => readFileSync(new URL("./llm.ts", import.meta.url), "utf8")

describe("compose — the two regions", () => {
  test("history is carried through untouched and in order", () => {
    const first = Message.user("one")
    const second = Message.assistant("two")
    const composed = ContextEditor.compose({ system: [], history: [first, second] })
    expect(composed.messages).toEqual([first, second])
  })

  test("a declared current-turn source is appended in the table's order, and absent ones are skipped", () => {
    const ground = Message.user("ground")
    const steps = Message.assistant("steps")
    const composed = ContextEditor.compose({
      system: [],
      history: [],
      currentTurn: { projectGrounding: ground, maxSteps: steps },
    })
    expect(composed.messages).toEqual([ground, steps])
  })

  test("🔴 nothing may be appended that is not a named current-turn source", () => {
    const kept = Message.user("history")
    const composed = ContextEditor.compose({
      system: [],
      history: [kept],
      currentTurn: { todoReminder: Message.user("checklist") } as never,
    })
    expect(composed.messages).toEqual([kept])
  })

  test("🔴 END-ONLY: history survives as a prefix, so nothing is spliced into the middle", () => {
    const one = Message.user("one")
    const two = Message.assistant("two")
    const note = Message.user("this turn only")
    const composed = ContextEditor.compose({
      system: [],
      history: [one, two],
      currentTurn: { maxSteps: note },
    })
    expect(ContextEditor.endOnly([one, two], composed.messages)).toBe(true)
    expect(composed.messages[0]).toEqual(one)
    expect(composed.messages[1]).toEqual(two)
    expect(composed.messages[2]).toEqual(note)
  })

  test("🔴 the guard CATCHES a splice into the middle", () => {
    const one = Message.user("one")
    const two = Message.assistant("two")
    expect(ContextEditor.endOnly([one, two], [one, Message.user("spliced"), two])).toBe(false)
  })
})

describe("measure — the cost of an insertion is visible", () => {
  test("reports the bytes each tail source adds", () => {
    const costs = ContextEditor.measure({ maxSteps: Message.assistant("budget") })
    expect(costs).toHaveLength(1)
    expect(costs[0]!.source).toBe("maxSteps")
    expect(costs[0]!.bytes).toBeGreaterThan(0)
  })
})

describe("🔴 the ratchet: one composer, and the reminder cannot come back", () => {
  test("the runner composes through ContextEditor", () => {
    expect(runnerSource()).toContain("ContextEditor.compose(")
  })

  test("the runner does not reach for the raw tail table", () => {
    expect(runnerSource()).not.toContain("ContextTemplate.tailMessages(")
  })

  test("the per-turn checklist reminder is gone from the wire", () => {
    const source = runnerSource()
    expect(source).not.toContain("TodoReminder")
    expect(source).not.toContain("todoReminder")
  })
})

describe("open items — the one definition the exit gate and the budget share", () => {
  test("pending and in_progress are open; completed and cancelled are not", () => {
    const todos = [
      { content: "a", status: "pending", priority: "medium" },
      { content: "b", status: "in_progress", priority: "medium" },
      { content: "c", status: "completed", priority: "medium" },
      { content: "d", status: "cancelled", priority: "medium" },
    ] as ReadonlyArray<SessionTodo.Info>
    expect(SessionTodo.openItems(todos).map((todo) => todo.content)).toEqual(["a", "b"])
  })

  test("the board renders every item, open ones first", () => {
    const board = SessionTodo.renderBoard([
      { content: "done thing", status: "completed", priority: "medium" },
      { content: "open thing", status: "in_progress", priority: "high" },
    ] as ReadonlyArray<SessionTodo.Info>)
    expect(board).toContain("todowrite")
    expect(board!.indexOf("open thing")).toBeLessThan(board!.indexOf("done thing"))
  })

  test("an empty checklist renders no board", () => {
    expect(SessionTodo.renderBoard([])).toBeUndefined()
  })
})
