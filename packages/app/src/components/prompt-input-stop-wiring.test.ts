import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = () =>
  readFileSync(join(import.meta.dir, "prompt-input.tsx"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
    .join("\n")

describe("the composer Stop control", () => {
  test("🔴 is a Stop whenever the agent is WORKING, not only when the composer is blank", () => {
    expect(source(), "the stop predicate moved — re-point this test, do not delete it").toContain(
      "const stopping = createMemo(() => working())",
    )
  })

  test("🔴 its click runs abort() — Esc's path — and a stuck stop cannot disable it", () => {
    const text = source()
    expect(text).toContain("void abort()")
    expect(text).toContain("disabled={!working() && blank() && !resuming()}")
    expect(text).not.toContain("stopping() && !!props.stop?.pending()")
  })

  test("🔴 a pressed Stop spins until the agent settles, then offers play to resume", () => {
    const text = source()
    expect(text).toContain('import { Spinner } from "@novaclaw/ui/spinner"')
    expect(text).toContain("props.stop?.pending()")
    expect(text).toContain("props.stop?.stopping()")
    expect(text).toContain("<Spinner")
    expect(text).toContain('"stop"')
    expect(text).toContain('"play"')
  })
})
