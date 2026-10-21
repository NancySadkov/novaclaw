import { describe, expect, test } from "bun:test"
import { canPickProject, selectedOption, type ComposerAgentControlState } from "./agent-option"


const option = (id: string, folder = `/scratch/${id}`, ownScratch = true, shortChat = false) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  folder,
  ownScratch,
  shortChat,
})

const state = (over: Partial<ComposerAgentControlState>): ComposerAgentControlState => ({
  options: [option("nova"), option("theron", "D:/books", false)],
  selectedID: undefined,
  working: false,
  onSelect: () => {},
  ...over,
})

describe("which colleague the chip is addressing", () => {
  test("the chosen one when there is a choice", () => {
    expect(selectedOption(state({ selectedID: "theron" }))?.id).toBe("theron")
  })

  test("the FIRST when nothing has been chosen — never nobody", () => {
    expect(selectedOption(state({}))?.id).toBe("nova")
  })

  test("an id that is no longer on the roster falls back rather than addressing nobody", () => {
    expect(selectedOption(state({ selectedID: "retired_last_week" }))?.id).toBe("nova")
  })

  test("an empty roster resolves to nothing, and the control renders nothing", () => {
    expect(selectedOption(state({ options: [] }))).toBeUndefined()
  })
})

describe("the chip's two shapes", () => {
  test("in a CHAT it is identity, not a picker", () => {
    const chat = state({ selectedID: "theron", readOnly: true })
    expect(chat.readOnly).toBe(true)
    expect(selectedOption(chat)?.name).toBe("Theron")
  })

  test("on the HOME bar it is a choice, and defaults to somebody", () => {
    const bar = state({})
    expect(bar.readOnly).toBeUndefined()
    expect(selectedOption(bar)?.id).toBe("nova")
  })

  test("carries the selected colleague's pure Chat posture beside its folder projection", () => {
    const chat = state({ options: [option("xenia", "/scratch/xenia", true, true)] })
    expect(selectedOption(chat)?.shortChat).toBe(true)
    expect(canPickProject(chat)).toBe(false)
    expect(canPickProject(state({ selectedID: "theron" }))).toBe(true)
  })
})
