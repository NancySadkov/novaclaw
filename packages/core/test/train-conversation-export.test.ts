import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionMessage } from "@novaclaw/core/session/message"
import { visceralCallID } from "@novaclaw/core/session/notice"
import { ConversationExport } from "@novaclaw/core/train/conversation-export"
import * as TrainPersona from "@novaclaw/core/train/persona"

const created = DateTime.makeUnsafe(0)
const ELARA = { id: ModelV2.ID.make("elara"), providerID: ProviderV2.ID.make("spark") }
const OLDER = { id: ModelV2.ID.make("glm"), providerID: ProviderV2.ID.make("xfield") }
const command = `node -e "console.log(1)"`

const asked = SessionMessage.User.make({ id: SessionMessage.ID.make("msg_asked"), type: "user", text: "how many?", time: { created } })

const replied = (id: string, model: typeof ELARA) =>
  SessionMessage.Assistant.make({
    id: SessionMessage.ID.make(id),
    type: "assistant",
    agent: "elara",
    model,
    content: [
      SessionMessage.AssistantReasoning.make({ type: "reasoning", id: "reasoning-0", text: "Count them.\n", time: { created } }),
      SessionMessage.AssistantText.make({ type: "text", id: "text-0", text: "\n\nI will count them.\n\n" }),
      SessionMessage.AssistantTool.make({
        type: "tool",
        id: visceralCallID("shell", id),
        name: "bash",
        provider: { executed: false, metadata: { visceral: { written: `~shell(${command})~` } } },
        state: SessionMessage.ToolStateCompleted.make({
          status: "completed",
          input: { command },
          content: [{ type: "text", text: "1\n" }],
          structured: {},
        }),
        time: { created, completed: created },
      }),
    ],
    time: { created, completed: created },
  })

describe("a chat exported as a training conversation", () => {
  test("it is what the colleague saw: reasoning apart, the call ending its turn, the outcome as the next turn", () => {
    const conversation = ConversationExport.conversationOf([asked, replied("msg_counted", ELARA)], "Counting")
    expect(conversation).toEqual({
      note: "Counting",
      messages: [
        { role: "user", content: "how many?" },
        { role: "assistant", content: `I will count them.\n\n~shell(${command})~`, reasoning_content: "Count them." },
        { role: "user", content: "~shell~ Output:\n```\n1\n```" },
      ],
    })
  })

  test("a turn written by an earlier model keeps its reasoning as reasoning, not as words", () => {
    const [, turn] = ConversationExport.conversationOf([asked, replied("msg_older", OLDER)], "Older").messages
    expect(turn).toMatchObject({ role: "assistant", reasoning_content: "Count them." })
    expect((turn as { content: string }).content).not.toContain("Count them.")
  })

  test("the file is a persona the trainer and the dataset editor accept", () => {
    const document = ConversationExport.document({
      agentName: "Elara",
      userName: "Nancy",
      conversation: ConversationExport.conversationOf([asked, replied("msg_counted", ELARA)], "Counting"),
      exported: 1,
    })
    const read = TrainPersona.read(document)
    if (!read.ok) throw new Error(read.error)
    expect(read.persona.conversations).toHaveLength(1)
    expect(read.persona.conversations[0]!.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"])
  })
})
