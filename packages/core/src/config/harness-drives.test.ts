import { describe, expect, test } from "bun:test"
import { ConfigHarnessDrives } from "./harness-drives"


describe("resolve", () => {
  test("an absent block leaves every live drive ON", () => {
    expect(ConfigHarnessDrives.resolve(undefined)).toEqual({
      set: false,
      children: true,
      imageShortcut: true,
    })
  })

  test("an empty block leaves every live drive ON", () => {
    expect(ConfigHarnessDrives.resolve({})).toEqual({
      set: false,
      children: true,
      imageShortcut: true,
    })
  })

  test("a malformed stored block leaves every live drive ON", () => {
    const enabled = {
      set: false,
      children: true,
      imageShortcut: true,
    } as const
    for (const malformed of [null, [], { children: 1 }]) {
      expect(ConfigHarnessDrives.resolve(malformed)).toEqual(enabled)
    }
  })

  test("switches are independent", () => {
    expect(ConfigHarnessDrives.resolve({ set: true, children: false })).toEqual({
      set: false,
      children: false,
      imageShortcut: true,
    })
  })

  test("the retired set drive stays off even when an old settings record enables it", () => {
    expect(
      ConfigHarnessDrives.resolve({
        set: true,
        children: false,
        imageShortcut: false,
      }),
    ).toEqual({
      set: false,
      children: false,
      imageShortcut: false,
    })
  })
})
