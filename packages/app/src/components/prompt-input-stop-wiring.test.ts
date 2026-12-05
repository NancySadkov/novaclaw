import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = () =>
  readFileSync(join(import.meta.dir, "prompt-input.tsx"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
    .join("\n")

describe("the composer Stop control", () => {
  test("🔴 the button's face comes from submitButtonOf, whose contract submit-button.test.ts pins", () => {
    expect(source()).toContain("submitButtonOf({ working: working(), blank: blank(), resuming: resuming(), stopFlight: stopFlight() })")
    expect(source()).toContain('const stopping = createMemo(() => shownButton() === "stop")')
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
