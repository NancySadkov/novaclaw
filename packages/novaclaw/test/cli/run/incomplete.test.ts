import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { incompleteMessage } from "@/cli/cmd/run/incomplete"


const here = path.dirname(fileURLToPath(import.meta.url))
const runSource = readFileSync(path.resolve(here, "../../../src/cli/cmd/run.ts"), "utf8")

describe("an incomplete run says which way it ended", () => {
  test("the two reasons do not share a message", () => {
    expect(incompleteMessage("disposed")).not.toBe(incompleteMessage("stream-ended"))
  })

  test("the disposed message names what actually causes it", () => {
    expect(incompleteMessage("disposed")).toMatch(/config change/i)
    expect(incompleteMessage("disposed")).toMatch(/disposed this instance/i)
  })

  test("neither message reports a turn that did not happen", () => {
    for (const reason of ["disposed", "stream-ended"] as const)
      expect(incompleteMessage(reason)).toMatch(/did not complete/)
  })

  test("run.ts checks for the disposal BEFORE the session filter", () => {
    const check = runSource.indexOf('event.type === "server.instance.disposed"')
    const filter = runSource.indexOf("if (scoped?.sessionID !== sessionID) continue")
    expect(check).toBeGreaterThan(-1)
    expect(filter).toBeGreaterThan(-1)
    expect(check).toBeLessThan(filter)
  })
})
