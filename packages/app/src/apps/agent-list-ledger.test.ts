import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"
import { listAgents } from "./agent-list"


const NOT_CARRIED: Readonly<Record<string, string>> = {
  strict: "harness override, read per-session rather than drawn on a tile",
  system: "the brief is fetched when a dialog opens, not carried in a list of every colleague",
  directory: "read from `config.directory`; `workspace` is the derived path a tile actually uses",
}

describe("every field the wire schema declares is accounted for", () => {
  const declared = Object.keys(AgentV2.Info.fields)

  test("🔴 the schema has fields to check — the ledger is not vacuously green", () => {
    expect(declared.length).toBeGreaterThan(10)
    expect(declared).toContain("paused")
    expect(declared).toContain("workspace")
  })

  test("🔴 each is either CARRIED by the loader or named as deliberately absent", async () => {
    const full: Record<string, unknown> = {
      id: "wren",
      mode: "primary",
      hidden: false,
      service: true,
      paused: true,
      name: "Wren",
      title: "Writer",
      description: "writes",
      superior: "nova",
      personality: "Patient and exact.",
      system: "the brief",
      avatar: "W",
      voice: true,
      voiceName: "af_bella",
      voiceStyle: "joyful",
      voiceEmotional: false,
      voiceAlways: true,
      visualDelivery: true,
      emojiReactions: true,
      touchDelivery: true,
      touchArrival: "tool",
      emotions: true,
      temperament: { warmth: 0.8, humor: 0.4, energy: 0.6 },
      emotionVoice: "caps",
      emotionSynonyms: { adoring: "lovestruck" },
      worldActions: ["cover", "steer"],
      visceralDiary: true,
      visceralReminders: true,
      diaryPageChars: 512,
      compactionDiaryLines: 3,
      visceralMode: true,
      currentTask: { title: "Review handshake", task: "reviewing the P2P handshake" },
      workspace: "C:/data/scratch/wren",
      directory: "C:/work",
      model: { providerID: "spark", id: "holo" },
      runtimeHeartbeatMinutes: 15,
      stuckCompactionThreshold: 4,
      unansweredMessageNudges: false,
      colleagueMessageIntervalMinutes: 90,
      adhocTools: [{ name: "weather", description: "Look up the weather", manual: "curl wttr.in" }],
      color: "amber",
      steps: 4,
      horizonDays: 7,
      scratchCleanup: false,
      toolLabels: true,
      teamCoordination: true,
      kind: "chat",
      operationMode: "unattended",
      exitReminders: false,
      waitForInput: true,
      introspection: true,
      waitReply: "No one is going to reply. Continue on your own.",
      waitReplyAs: "note",
      sensitivity: { faint: 0.01, clear: 0.1, overwhelming: 1 },
      goal: "Keep improving the manuscript.",
      contextBudget: true,
      surgicalEdits: true,
      quality: true,
      affective: true,
      needsTaxonomy: "smart",
      reasoningBudget: 0,
      maxToolTimeoutMs: 600_000,
      schedulerSliceMinutes: 20,
      noSubstitute: true,
      fullAccess: false,
      strict: { enabled: true },
      qualityConfig: {},
      context: {},
      compaction: {},
      tools: { bash: false },
      permissions: [],
    }
    for (const field of declared) expect(full).toHaveProperty(field)

    const [row] = await listAgents({
      agent: { list: async () => ({ data: { data: [full] } }) },
    } as never)
    expect(row?.service).toBe(true)
    expect(row?.personality).toBe("Patient and exact.")
    expect(row?.config?.["unansweredMessageNudges"], "a saved opt-out would show as on again").toBe(false)
    expect(row?.config?.["colleagueMessageIntervalMinutes"]).toBe(90)
    expect(row?.config?.["stuckCompactionThreshold"]).toBe(4)
    expect(row?.config?.["voice"], "a saved read-aloud switch would show as off again").toBe(true)
    expect(row?.config?.["voiceName"], "a chosen voice would fall back to the studio default").toBe("af_bella")
    expect(row?.config?.["voiceStyle"], "a chosen delivery would fall back to the voice's own").toBe("joyful")
    expect(AgentV2.isColleague(row!)).toBe(false)
    const carried = new Set([...Object.keys(row ?? {}), ...Object.keys((row?.config ?? {}) as object)])
    const missing = declared.filter((field) => !carried.has(field) && NOT_CARRIED[field] === undefined)
    expect(missing).toEqual([])
  })

  test("⚠️ the exclusion list names nothing the schema has dropped", () => {
    expect(Object.keys(NOT_CARRIED).filter((field) => !declared.includes(field))).toEqual([])
  })
})
