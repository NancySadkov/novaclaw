import { describe, expect, test } from "bun:test"
import { errorChain } from "../src/util/error"

describe("errorChain", () => {
  test("names every layer of a wrapped failure, outermost first", () => {
    const thrown = new Error("Failed query: select count(*) from session_message", {
      cause: new Error("Failed to execute statement: Value is too large to be represented as a JavaScript number", {
        cause: { _tag: "SqlError/ExecuteError", message: "SQLITE_TOOBIG" },
      }),
    })

    expect(errorChain(thrown)).toBe(
      "Failed query: select count(*) from session_message" +
        " — caused by: Failed to execute statement: Value is too large to be represented as a JavaScript number" +
        " — caused by: SQLITE_TOOBIG",
    )
  })

  test("a cause that points at itself, or a chain deeper than the limit, terminates", () => {
    const cyclic: { message: string; cause?: unknown } = { message: "looping" }
    cyclic.cause = cyclic
    expect(errorChain(cyclic)).toBe("looping")

    let deep: Error = new Error("layer 9")
    for (let layer = 8; layer >= 0; layer--) deep = new Error(`layer ${layer}`, { cause: deep })
    expect(errorChain(deep).split(" — caused by: ")).toEqual(["layer 0", "layer 1", "layer 2", "layer 3", "layer 4", "layer 5"])
  })

  test("a repeated message is not printed twice", () => {
    expect(errorChain(new Error("same", { cause: new Error("same") }))).toBe("same")
  })

  test("values that are not errors still produce a readable line", () => {
    expect(errorChain("plain string")).toBe("plain string")
    expect(errorChain({ message: "record with a message" })).toBe("record with a message")
    expect(errorChain(undefined)).toBe("")
    expect(errorChain({})).toBe("")
  })
})
