import { describe, expect, test } from "bun:test"
import { BrowserTool } from "./browser"

describe("a malformed call is refused before any browser starts", () => {
  const refused = async (input: Parameters<typeof BrowserTool.run>[0], message: string) => {
    let caught: Error | undefined
    try {
      await BrowserTool.run(input, "ses_browser_test")
    } catch (error) {
      caught = error as Error
    }
    expect(caught?.message ?? "nothing was raised").toContain(message)
  }

  test("open needs an address", () => refused({ action: "open" }, "open needs a url"))
  test("open refuses a blank address", () => refused({ action: "open", url: "   " }, "open needs a url"))
  test("open refuses an address that is not a web page", () =>
    refused({ action: "open", url: "mailto:someone@example.com" }, "mailto addresses are not web pages"))
  test("open refuses file:, so the browser cannot read the disk around the file tools", () =>
    refused({ action: "open", url: "file:///C:/Windows/win.ini" }, "file addresses are not web pages"))
  test("click needs an id from the last elements result", () => refused({ action: "click" }, "needs an id"))
  test("type needs an id", () => refused({ action: "type", text: "hello" }, "needs an id"))
  test("key needs a key", () => refused({ action: "key" }, "key needs one of"))
})

describe("what the model is told", () => {
  test("the description promises no window and no focus, and names every action", () => {
    for (const phrase of ["no window", "no focus", "no pointer", "open", "text", "elements", "click", "type", "key", "screenshot", "back"])
      expect(BrowserTool.description).toContain(phrase)
  })

  test("it says the browser has its own profile, so the human's session is not reused", () => {
    expect(BrowserTool.description).toContain("not signed in")
    expect(BrowserTool.description).toContain("read_text")
  })

  test("the deferred metadata is the exported pieces, not a copy", () => {
    expect(BrowserTool.metadata.description).toBe(BrowserTool.description)
    expect(BrowserTool.metadata.input).toBe(BrowserTool.Input)
    expect(BrowserTool.metadata.sideEffect).toBe("non-idempotent")
  })
})
