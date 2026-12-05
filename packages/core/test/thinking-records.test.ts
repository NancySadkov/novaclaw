import { expect, test } from "bun:test"
import { DateTime } from "effect"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"

const model = { id: "qwen", provider: "local" } as never

const assistant = (content: readonly unknown[]) =>
  ({
    id: "msg_a",
    sessionID: "ses_records",
    type: "assistant",
    model: { providerID: "local", id: "qwen" },
    content,
    time: { created: DateTime.makeUnsafe(1), completed: DateTime.makeUnsafe(2) },
    finish: "stop",
  }) as never

test("what happened mid-thought stays as words, since a chat template may drop the thinking around it", () => {
  const [lowered] = toLLMMessages(
    [
      assistant([
        { type: "reasoning", id: "reasoning-0", text: "Planning the fix." },
        { type: "reasoning", id: "felt-0", text: "~system `job 3 (pid 9) ended with exit code 0 after 8 s; output ends: done`~" },
        { type: "reasoning", id: "visceral-thought-0", text: "~alarm 5m `check build`~ Set." },
      ]),
    ],
    model,
  )
  const parts = (lowered as { content: readonly { type: string; text?: string }[] }).content
  expect(parts.map((part) => part.type)).toEqual(["reasoning", "text", "text"])
  expect(parts[1]!.text).toContain("job 3 (pid 9) ended")
})
