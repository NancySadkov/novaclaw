import { describe, expect, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2/client"
import {
  serializeContextSegment,
  serializeSessionTranscript,
  sessionExportFilename,
} from "./session-context-export"

const messages = [
  { id: "system-1", type: "system", text: "stand tall", time: { created: 1 } },
  { id: "user-1", type: "user", text: "hello", time: { created: 2 } },
  {
    id: "assistant-1",
    type: "assistant",
    agent: "nova",
    model: { providerID: "local", id: "small" },
    content: [
      { id: "text-1", type: "text", text: "Hi" },
      { id: "reasoning-1", type: "reasoning", text: "Think" },
      { id: "tool-1", type: "tool", tool: "read", state: { status: "pending", input: "{}" } },
    ],
    time: { created: 3 },
  },
] as unknown as SessionMessage[]

describe("session context exports", () => {
  test("exports the complete native transcript as text", () => {
    const output = serializeSessionTranscript(messages)
    expect(output).toContain('"id": "system-1"')
    expect(output).toContain('"id": "user-1"')
    expect(output).toContain('"id": "assistant-1"')
  })

  test("keeps prose and tool payloads in their own segment exports", () => {
    const assistant = serializeContextSegment({ key: "assistant", messages, estimatedTokens: 2 })
    const tool = serializeContextSegment({ key: "tool", messages, estimatedTokens: 1 })

    expect(assistant).toContain('"id": "text-1"')
    expect(assistant).toContain('"id": "reasoning-1"')
    expect(assistant).not.toContain('"id": "tool-1"')
    expect(tool).toContain('"id": "tool-1"')
    expect(tool).not.toContain('"id": "text-1"')
  })

  test("exports provider overhead honestly when no raw message owns it", () => {
    const output = serializeContextSegment({ key: "other", messages, estimatedTokens: 842 })
    expect(output).toContain('"estimatedTokens": 842')
    expect(output).toContain("not represented by a native session message")
  })

  test("creates portable text filenames", () => {
    expect(sessionExportFilename("Nóva / Research", "transcript")).toBe("nova-research-transcript.txt")
    expect(sessionExportFilename("???", "system-context")).toBe("session-system-context.txt")
  })
})
