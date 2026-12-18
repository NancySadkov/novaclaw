import { describe, expect, test } from "bun:test"
import { PromptManager } from "./prompt-manager"
import { OfficerPrompt } from "../../officer-prompt"

const base: PromptManager.Input = {
  kind: "agent",
  name: "Iris",
  title: "Reviewer",
  superior: "Nova",
  subordinates: [{ name: "Theron" }],
  jobInstructions: "Review the manuscript.",
  os: "Windows_NT",
  kernelRelease: "10.0.22631",
  arch: "x64",
  shell: "C:/Git/bin/bash.exe",
  owner: "nangl",
  scratch: "C:/data/scratch/iris",
  goal: undefined,
  unattended: false,
  taskBoard: true,
  memoText: undefined,
  project: undefined,
  projectFiles: undefined,
  workLog: undefined,
}

describe("PromptManager — the one system prompt", () => {
  test("it tells the model an unmarked message is the person, here now, and never calls them away", () => {
    const text = PromptManager.generate(base)
    expect(text).toContain("nangl writes to you in this chat: a message with no mark is nangl, here and now.")
    expect(text).not.toContain("until they return")
  })

  test("an agent prompt is one monolithic block with interpolated environment, identity and brief", () => {
    const text = PromptManager.generate(base)
    expect(text).toContain("You're officer agent of a NovaClaw instance")
    expect(text).toContain("Maintain todo files 50kb capped.")
    expect(text).toContain("This instance runs on Windows_NT 10.0.22631 / x64.")
    expect(text).toContain("Shell: C:/Git/bin/bash.exe")
    expect(text).toContain("Instance operator is nangl.")
    expect(text).toContain("Your name is Iris. Your job title is Reviewer.")
    expect(text).toContain("Your superior is Nova")
    expect(text).toContain("Your subordinates are Theron (task: none set yet).")
    expect(text).toContain("Job Instructions: Review the manuscript.")
    expect(text).toContain(
      "C:/data/scratch/iris is your private intermediate files workspace; don't litter project's folder.",
    )
    expect(text).not.toContain("personality and standing instructions")
    expect(text).not.toContain("Use ImageMagick for basic graphics work.")
  })

  test("environment-only differences are not worth announcing, and anything else is", () => {
    const one = PromptManager.generate(base)
    const environment = PromptManager.generate({
      ...base,
      os: "Msys",
      kernelRelease: "3.6.10-710e5275.x86_64",
      arch: "x86_64",
      shell: "C:/Downloads/2/nova-new/resources/third-party/portable-git/usr/bin/bash.exe",
    })

    expect(PromptManager.environmentOnly(one, environment)).toBeTrue()
    expect(PromptManager.environmentOnly(environment, one)).toBeTrue()
    expect(PromptManager.environmentOnly(one, one)).toBeFalse()
    expect(
      PromptManager.environmentOnly(one, PromptManager.generate({ ...base, jobInstructions: "Different work." })),
    ).toBeFalse()
  })

  test("a pure chat is its job instructions and nothing else", () => {
    expect(PromptManager.generate({ ...base, kind: "chat", jobInstructions: "Talk with care." })).toBe(
      "Talk with care.",
    )
    expect(PromptManager.generate({ ...base, kind: "chat", jobInstructions: "   " })).toBe("")
    expect(PromptManager.generate({ ...base, kind: "chat", jobInstructions: undefined })).toBe("")
  })

  test("an agent with viscerals is told at the tool search that they are not tools; one without is not told", () => {
    const visceral = PromptManager.generate({ ...base, viscerals: "# Viscerals\n~calc <expression>~ computes." })
    expect(visceral).toContain(PromptManager.VISCERALS_ARE_NOT_TOOLS)
    expect(visceral.indexOf(PromptManager.VISCERALS_ARE_NOT_TOOLS)).toBeLessThan(visceral.indexOf("memo_set"))
    expect(PromptManager.generate(base)).not.toContain(PromptManager.VISCERALS_ARE_NOT_TOOLS)
  })

  test("an agent whose tools are viscerals is told its tools use that syntax, never a native call format", () => {
    const prompt = PromptManager.generate({ ...base, viscerals: "# Viscerals\n~calc <expression>~ computes.", toolsAsViscerals: true })
    expect(prompt).toContain(PromptManager.TOOLS_ARE_VISCERALS)
    expect(prompt).not.toContain(PromptManager.VISCERALS_ARE_NOT_TOOLS)
    expect(prompt).not.toContain("call tool_search")
  })

  test("the owning human never receives a harness prompt", () => {
    expect(PromptManager.generate({ ...base, kind: "human" })).toBe("")
    expect(PromptManager.generate({ ...base, kind: "human", personality: "Curious and warm." })).toBe("")
  })

  test("a personality replaces the default opening paragraph and keeps the rest of the prompt", () => {
    const standard = PromptManager.generate(base)
    expect(standard.startsWith(`${OfficerPrompt.DEFAULT_PERSONALITY}\n\n${PromptManager.AGENT_PREAMBLE}`)).toBeTrue()
    expect(standard.startsWith("You're officer agent of a NovaClaw instance - multi-agent AI workgroup")).toBeTrue()

    const grounded = PromptManager.generate({ ...base, personality: "  Curious, patient, and exact.  " })
    expect(grounded.startsWith(`Curious, patient, and exact.\n\n${PromptManager.AGENT_PREAMBLE}`)).toBeTrue()
    expect(grounded).not.toContain(OfficerPrompt.DEFAULT_PERSONALITY)
    expect(grounded).not.toContain("You're officer agent of a NovaClaw instance")
    expect(grounded.slice("Curious, patient, and exact.".length)).toBe(
      standard.slice(OfficerPrompt.DEFAULT_PERSONALITY.length),
    )

    expect(PromptManager.generate({ ...base, personality: " \n " })).toBe(standard)
    expect(PromptManager.generate({ ...base, personality: undefined })).toBe(standard)

    expect(PromptManager.generate({ ...base, kind: "chat", jobInstructions: "Talk with care." })).toBe(
      "Talk with care.",
    )
    expect(
      PromptManager.generate({ ...base, kind: "chat", personality: "Curious.", jobInstructions: "Talk with care." }),
    ).toBe("Curious.\n\nTalk with care.")
    expect(PromptManager.generate({ ...base, kind: "chat", personality: "Curious.", jobInstructions: " " })).toBe(
      "Curious.",
    )
  })

  test("the goal appears only while unattended, and memos render as `Name: value` lines", () => {
    const lazy = PromptManager.generate(base)
    expect(lazy).not.toContain("durable goal")
    const unattended = PromptManager.generate({
      ...base,
      unattended: true,
      goal: "Ship the reviewed manuscript.",
      memoText: "Path: C:/manuscripts\nDecision: Keep chapter 4",
      project: "C:/books",
      workLog: "C:/log.json",
    })
    expect(unattended).toContain("Your durable goal, set for you by whoever assigned this work:")
    expect(unattended).toContain("Ship the reviewed manuscript.")
    expect(unattended).toContain("# memo_set memos")
    expect(unattended).toContain("Path: C:/manuscripts")
    expect(unattended).toContain("Decision: Keep chapter 4")
    const memoAt = unattended.indexOf("# memo_set memos")
    expect(memoAt).toBeGreaterThan(unattended.indexOf("Earlier work-log: C:/log.json"))
    expect(unattended.slice(memoAt)).toContain("Path: C:/manuscripts")
  })

  test("the project listing is byte-bounded and says when it truncated", () => {
    const text = PromptManager.generate({
      ...base,
      project: "C:/books",
      projectFiles: ["a.md", "b.md"],
    })
    expect(text).toContain("Your project is C:/books")
    expect(text).toContain("It has following files:\na.md, b.md")

    const big = Array.from({ length: 400 }, (_, index) => `chapter-${index}-${"x".repeat(20)}.md`)
    const bounded = PromptManager.renderProjectFiles(big)
    expect(Buffer.byteLength(bounded.split("\n")[0]!, "utf8")).toBeLessThanOrEqual(PromptManager.PROJECT_LIST_BUDGET)
    expect(bounded).toContain("<use ls to list the rest>")
  })

  test("an earlier work-log is named only when one exists", () => {
    expect(PromptManager.generate(base)).not.toContain("Earlier work-log")
    expect(PromptManager.generate({ ...base, workLog: "C:\\Users\\nangl\\.local\\share\\oldlog-1.json" })).toContain(
      "Earlier work-log: C:/Users/nangl/.local/share/oldlog-1.json",
    )
  })

  test("prompt-facing Windows paths keep every separator through text serialization", () => {
    const text = PromptManager.generate({
      ...base,
      shell: "C:\\Users\\nangl\\.local\\bin\\bash.exe",
      scratch: "C:\\Users\\nangl\\.local\\share\\novaclaw\\scratch\\geryon",
      project: "C:\\Users\\nangl\\.local\\share\\novaclaw",
      workLog: "C:\\Users\\nangl\\.local\\share\\novaclaw\\scratch\\geryon\\tmp\\oldlog-1.json",
    })
    expect(text).toContain("Shell: C:/Users/nangl/.local/bin/bash.exe")
    expect(text).toContain(
      "C:/Users/nangl/.local/share/novaclaw/scratch/geryon is your private intermediate files workspace; don't litter project's folder.",
    )
    expect(text).toContain("Your project is C:/Users/nangl/.local/share/novaclaw")
    expect(text).toContain(
      "Earlier work-log: C:/Users/nangl/.local/share/novaclaw/scratch/geryon/tmp/oldlog-1.json",
    )
    expect(text).not.toContain("C:/Users/nangl.local")
  })

  test("`You have no subordinates` replaces an empty list, and an absent superior means the owner", () => {
    const text = PromptManager.generate({ ...base, superior: undefined, subordinates: [] })
    expect(text).toContain("Your superior is nangl")
    expect(text).toContain("You have no subordinates.")
  })

  test("the task line is always present, and reads `none set yet` when unset", () => {
    expect(PromptManager.generate(base)).toContain("Your task - set/clear with coordination tool: none set yet.")
    expect(PromptManager.generate({ ...base, task: "reviewing the P2P handshake" })).toContain(
      "Your task - set/clear with coordination tool: reviewing the P2P handshake.",
    )
  })

  test("machinery and workers do not get a task line", () => {
    expect(PromptManager.generate({ ...base, taskBoard: false })).not.toContain("coordination tool")
  })

  test("a superior's subordinate list carries each report's task", () => {
    const text = PromptManager.generate({
      ...base,
      subordinates: [{ name: "Theron", task: "build the parser" }, { name: "Xenia" }],
    })
    expect(text).toContain("Your subordinates are Theron (task: build the parser), Xenia (task: none set yet).")
  })
})
