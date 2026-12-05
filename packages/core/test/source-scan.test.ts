import { describe, expect, test } from "bun:test"
import { stripComments } from "@novaclaw/core/test/source-scan"

describe("stripComments reads a shell or Python file by its own comment rules", () => {
  test("a shell comment is blanked, and a # that is code survives", () => {
    const shell = [
      "#!/bin/sh",
      "# train_lora.py before need_memory",
      'echo "${list# }" # trailing note',
      "sed -e \"s#a#b#\" file",
      "count=$#",
      "echo 'it # stays'",
      "need_memory || exit 1",
    ].join("\n")
    const stripped = stripComments(shell, "train.sh")
    expect(stripped.split("\n")).toHaveLength(7)
    expect(stripped).not.toContain("train_lora.py")
    expect(stripped).not.toContain("trailing note")
    expect(stripped).toContain('echo "${list# }"')
    expect(stripped).toContain('sed -e "s#a#b#" file')
    expect(stripped).toContain("count=$#")
    expect(stripped).toContain("echo 'it # stays'")
    expect(stripped.indexOf("need_memory")).toBeGreaterThan(0)
  })

  test("a Python comment is blanked, and a # inside any string survives", () => {
    const python = [
      "# scheduler.step() before optimizer.step()",
      'label = "#1"',
      "x = 1# inline",
      'doc = """',
      "# not a comment inside a docstring",
      '"""',
      "optimizer.step()",
    ].join("\n")
    const stripped = stripComments(python, "train_lora.py")
    expect(stripped).not.toContain("scheduler.step()")
    expect(stripped).not.toContain("inline")
    expect(stripped).toContain('label = "#1"')
    expect(stripped).toContain("# not a comment inside a docstring")
    expect(stripped).toContain("optimizer.step()")
  })

  test("a TypeScript file still goes through the parser", () => {
    const stripped = stripComments("const a = 1 // note\n", "a.ts")
    expect(stripped).toContain("const a = 1")
    expect(stripped).not.toContain("note")
    expect(stripped).toHaveLength("const a = 1 // note\n".length)
  })
})
