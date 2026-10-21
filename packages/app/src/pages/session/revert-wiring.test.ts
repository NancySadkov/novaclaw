import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const read = (...segments: string[]) => readFileSync(join(import.meta.dir, ...segments), "utf8")

const commands = read("use-session-commands.tsx")
const controller = read("revert-controller.ts")
const page = read("..", "session.tsx")
const timeline = read("timeline", "native-timeline.tsx")
const model = read("timeline", "model.ts")

const fn = (source: string, name: string) => {
  const start = source.search(new RegExp(`const ${name} = async \\(`))
  expect(start).toBeGreaterThan(-1)
  const rest = source.slice(start)
  const end = rest.search(/\n {2}\S/)
  expect(end).toBeGreaterThan(0)
  return rest.slice(0, end)
}

describe("revert wiring", () => {
  test("/undo and /redo go through the shared mutations, never a bare revert.stage", () => {
    expect(fn(commands, "undo")).toContain("actions.stageRevert(")
    expect(fn(commands, "redo")).toContain("actions.restoreRevert(")

    expect(commands).not.toContain("client.v2.session.revert.")
  })

  test("the session page supplies those two mutations to the command hook", () => {
    const call = page.slice(page.indexOf("useSessionCommands({"), page.indexOf("const openReviewFile"))
    expect(call).toContain("stageRevert:")
    expect(call).toContain("restoreRevert:")
  })

  test("both revert mutations refetch the session record after staging", () => {
    const staging = controller.slice(
      controller.indexOf("const revertMutation"),
      controller.indexOf("const reverting"),
    )
    expect(staging.match(/client\.v2\.session\.get\(/g)?.length).toBe(2)
  })

  test("the transcript render path applies the staged boundary", () => {
    expect(timeline).toContain("selectVisibleMessages")
    expect(timeline).toContain("revertMessageID?: string")
    expect(timeline).toContain("selectVisibleMessages(stored(), props.revertMessageID)")
    expect(timeline).toContain("messages={messages()}")
    expect(timeline).not.toContain("messages={stored()}")

    expect(page).toContain("revertMessageID={revertMessageID()}")
  })

  test("message navigation and the transcript share one visibility rule", () => {
    expect(model).toContain("selectVisibleMessages")
    expect(model).not.toContain("message.id < revertMessageID")
  })

  test("every commit boundary is computed over the FULL message list", () => {
    for (const name of ["discardRolled", "revertToPrompt"]) {
      const body = fn(controller, name)
      expect(body).toContain("commitBoundaryID(input.serverSync().nativeMessages.messages(sessionID) ?? [], ")
      expect(body).not.toContain("userMessages()")
    }
  })

  test("the dock's Discard still routes through the one commit sequence", () => {
    expect(fn(controller, "discardRolled")).toContain("commitRevertTo(sessionID, boundaryID)")
    expect(fn(controller, "revertToPrompt")).toContain("commitRevertTo(sessionID, boundaryID)")
    const commit = controller.indexOf("client.v2.session.revert.commit(")
    expect(commit).toBeGreaterThan(-1)
    expect(fn(controller, "commitRevertTo")).toContain("client.v2.session.revert.commit(")
    expect(controller.match(/client\.v2\.session\.revert\.commit\(/g)?.length).toBe(1)
  })
})
