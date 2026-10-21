import { describe, expect, test } from "bun:test"
import type { ToolDefinition } from "@novaclaw/llm"
import { ReadTool } from "@novaclaw/core/tool/read"
import { VisionCopy } from "@novaclaw/core/session/runner/vision-copy"


const def = (name: string, description: string): ToolDefinition =>
  ({ name, description, inputSchema: {} }) as ToolDefinition

const READ = def(ReadTool.name, ReadTool.DESCRIPTION)
const OTHER = def("bash", "Run a shell command.")
const TOOLS = [READ, OTHER] as const

const describeRead = (declared: ReadonlyArray<string> | undefined) =>
  VisionCopy.forCapabilities(TOOLS, declared).find((tool) => tool.name === ReadTool.name)!.description

describe("vision copy is spared from text-only models", () => {
  test("a declared text-only model loses the image promise, and only that", () => {
    const stripped = VisionCopy.forCapabilities(TOOLS, ["text"])
    const read = stripped.find((tool) => tool.name === ReadTool.name)!
    expect(read.description).toBe(ReadTool.DESCRIPTION_TEXT_ONLY)
    expect(read.description).not.toContain("arrives as a picture you can see")
    expect(read.description).not.toContain("LOOK AT an image")
    expect(read.description.toLowerCase()).not.toContain("png")
    expect(read.description).toContain("Read a file")
    expect(read.description).toContain("list a directory")
    expect(read.description).toContain("read-hex")
    expect(stripped.find((tool) => tool.name === "bash")).toBe(OTHER)
  })

  test("a vision model keeps the wording that was measured to make it look", () => {
    expect(VisionCopy.forCapabilities(TOOLS, ["text", "image"])).toBe(TOOLS)
    expect(describeRead(["image"])).toBe(ReadTool.DESCRIPTION)
    expect(describeRead(["text", "Image"])).toBe(ReadTool.DESCRIPTION)
  })

  test("UNKNOWN is not the same as no-vision — the tri-state decides the default", () => {
    expect(VisionCopy.forCapabilities(TOOLS, undefined)).toBe(TOOLS)
    expect(VisionCopy.forCapabilities(TOOLS, [])).toBe(TOOLS)
  })

  test("the two descriptions differ ONLY by the image sentences", () => {
    const tail = "Prefer this over bash cat/head/tail."
    expect(ReadTool.DESCRIPTION).toContain(tail)
    expect(ReadTool.DESCRIPTION_TEXT_ONLY).toContain(tail)
    const sharedFrom = (text: string) => text.slice(text.indexOf(tail))
    expect(sharedFrom(ReadTool.DESCRIPTION_TEXT_ONLY)).toBe(sharedFrom(ReadTool.DESCRIPTION))
    expect(ReadTool.DESCRIPTION_TEXT_ONLY.length).toBeLessThan(ReadTool.DESCRIPTION.length)
  })

  test("a read tool whose description was already customized is left alone", () => {
    const custom = [def(ReadTool.name, "A totally different read.")] as const
    expect(VisionCopy.forCapabilities(custom, ["text"])).toBe(custom)
  })
})
