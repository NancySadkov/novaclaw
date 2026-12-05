import { describe, expect, test } from "bun:test"
import { withNameVariables } from "./dataset-names"

describe("withNameVariables", () => {
  test("replaces whole-word names in every nested text, leaving notes, parts of words and existing marks", () => {
    const input = {
      system_prompt: "You are Elara. Elara's owner is Nancy.",
      conversations: [
        {
          note: "Elara and Nancy, kept",
          messages: [
            { role: "user", content: "Nancy here, NancyBook, nancy.sadkov@proton.me, #<AGENTNAME> stays" },
            {
              role: "assistant",
              content: "Elara.",
              tool_calls: [{ function: { name: "message", arguments: { to: "Nancy" } } }],
            },
          ],
        },
      ],
    }
    const result = withNameVariables(input, { agent: "Elara", user: "Nancy" })
    expect(result.count).toBe(6)
    expect(result.value.system_prompt).toBe("You are #<AGENTNAME>. #<AGENTNAME>'s owner is #<USERNAME>.")
    expect(result.value.conversations[0]!.note).toBe("Elara and Nancy, kept")
    expect(result.value.conversations[0]!.messages[0]!.content).toBe(
      "#<USERNAME> here, NancyBook, nancy.sadkov@proton.me, #<AGENTNAME> stays",
    )
    expect(result.value.conversations[0]!.messages[1]!.tool_calls![0]!.function.arguments).toEqual({ to: "#<USERNAME>" })
  })

  test("a name with regex characters is matched literally, and empty names change nothing", () => {
    expect(withNameVariables("Mr. X+ met Mr. X+", { agent: "Mr. X+" }).count).toBe(2)
    expect(withNameVariables("anything", { agent: " ", user: undefined })).toEqual({ value: "anything", count: 0 })
  })
})
