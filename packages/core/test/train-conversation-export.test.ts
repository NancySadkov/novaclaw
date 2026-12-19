import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionMessage } from "@novaclaw/core/session/message"
import { visceralCallID } from "@novaclaw/core/session/notice"
import { ConversationExport } from "@novaclaw/core/train/conversation-export"
import { Genome, GenomeTemplate } from "@novaclaw/core/genome"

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
        time: { created, ran: created, completed: created },
      }),
    ],
    time: { created, completed: created },
  })

describe("a chat exported as a training conversation", () => {
  test("it is what the colleague saw: reasoning apart, the call ending its turn, the outcome as the next turn", () => {
    const conversation = ConversationExport.conversationOf([asked, replied("msg_counted", ELARA)], "Counting")
    expect(conversation).toEqual([
      "note:Counting",
      "system_prompt",
      "mate:how many?",
      "reason:Count them.",
      `you:I will count them.\n\n~shell(${command})~`,
      "mate:~shell~ Output:\n```\n1\n```",
    ])
  })

  test("a turn written by an earlier model keeps its reasoning as reasoning, not as words", () => {
    const segment = ConversationExport.conversationOf([asked, replied("msg_older", OLDER)], "Older")
    expect(segment).toContain("reason:Count them.")
    expect(segment.find((element) => element.startsWith("you:"))).not.toContain("Count them.")
  })

  test("the file is a genome the trainer and the genome editor accept", () => {
    const document = ConversationExport.document({
      agentName: "Elara",
      userName: "Nancy",
      conversation: ConversationExport.conversationOf([asked, replied("msg_counted", ELARA)], "Counting"),
      exported: 1,
    })
    const read = Genome.sectionsRead(document as unknown as Record<string, unknown>, "Nancy")
    if (!read.ok) throw new Error(read.error)
    expect(read.value.sections[0]!.examples).toHaveLength(1)
    expect(read.value.sections[0]!.examples[0]!.example.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"])
    expect(document.variables).toEqual(GenomeTemplate.nameVariables("Elara", "Nancy"))
    expect(document).not.toHaveProperty("agent_name")
  })
})
