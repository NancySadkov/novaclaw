import { describe, expect, test } from "bun:test"
import { Marked } from "marked"
import { markedVisceralTilde } from "./marked"

const html = (source: string) => new Marked(markedVisceralTilde()).parse(source, { async: false }) as string

describe("single tildes belong to viscerals, not to strikethrough", () => {
  test("a visceral call stays as written", () => {
    const out = html("I check ~recall nancy birthday~ Recalled `2026-11-30 her birthday`.")
    expect(out).not.toContain("<del>")
    expect(out).toContain("~recall nancy birthday~")
  })

  test("two calls in a row stay as written", () => {
    const out = html("~time~ It is 10:00:00 (UTC+3). ~date~ Today is 2026-12-03, Thursday.")
    expect(out).not.toContain("<del>")
    expect(out).toContain("~time~")
    expect(out).toContain("~date~")
  })

  test("double tildes still strike through", () => {
    expect(html("this is ~~gone~~ now")).toContain("<del>gone</del>")
  })

  test("an unclosed double tilde is plain text", () => {
    const out = html("a ~~ b")
    expect(out).not.toContain("<del>")
    expect(out).toContain("~~")
  })
})
