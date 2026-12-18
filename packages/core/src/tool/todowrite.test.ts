import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Input, MAX_ITEMS, MAX_ITEM_TOKENS, budgetRefusal, settled } from "./todowrite"
import { SessionTodo } from "../session/todo"
import { Token } from "../util/token"

const item = (content: string, status = "pending"): SessionTodo.Info => ({
  content,
  status: status as SessionTodo.Info["status"],
  priority: "medium",
})

const atLeast = (tokens: number): string => {
  let text = ""
  while (Token.estimate(text) < tokens) text += "detail "
  return text.trim()
}

describe("the checklist budget", () => {
  test("a list at the cap is accepted", () => {
    const todos = Array.from({ length: MAX_ITEMS }, (_, index) => item(`step ${index}`))
    expect(budgetRefusal(todos)).toBeUndefined()
  })

  test("one item over the cap is refused, and the refusal says what to do first", () => {
    const todos = Array.from({ length: MAX_ITEMS + 1 }, (_, index) => item(`step ${index}`))
    const refusal = budgetRefusal(todos)
    expect(refusal).toContain(String(MAX_ITEMS))
    expect(refusal).toContain("Complete the open ones")
    expect(refusal).toContain("remove the finished or obsolete ones")
  })

  test("an item at the token cap is accepted", () => {
    const justUnder = atLeast(MAX_ITEM_TOKENS - 5)
    expect(Token.estimate(justUnder)).toBeLessThanOrEqual(MAX_ITEM_TOKENS)
    expect(budgetRefusal([item(justUnder)])).toBeUndefined()
  })

  test("an oversized item is refused and points at the file escape hatch", () => {
    const refusal = budgetRefusal([item(atLeast(MAX_ITEM_TOKENS * 3))])
    expect(refusal).toContain(String(MAX_ITEM_TOKENS))
    expect(refusal).toContain("put the detail in a file")
  })

  test("the item count is checked before the item size", () => {
    const todos = Array.from({ length: MAX_ITEMS + 1 }, () => item(atLeast(MAX_ITEM_TOKENS * 3)))
    expect(budgetRefusal(todos)).toContain(String(MAX_ITEMS))
  })
})

describe("writing the checklist", () => {
  test("an item written without a priority is accepted and kept at medium", () => {
    const written = Schema.decodeUnknownSync(Input)({ todos: [{ content: "write blurbs", status: "pending" }] })
    expect(settled(written.todos, [], Date.UTC(2026, 11, 15, 11, 37, 50))).toEqual([
      { content: "write blurbs", status: "pending", priority: "medium", started: expect.stringMatching(/^2026-12-15T\d\d:37:50$/) },
    ])
  })
})
