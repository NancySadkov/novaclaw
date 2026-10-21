import { describe, expect, test } from "bun:test"
import { createRefCountMap } from "./refcount"
import { withTransientOwner } from "./transient-owner"

describe("withTransientOwner", () => {
  const harness = () => {
    const removed: string[] = []
    const map = createRefCountMap(
      (key) => key,
      (key) => removed.push(key),
    )
    return { removed, map }
  }

  test("N ownerless acquisitions settle back to zero", async () => {
    const { removed, map } = harness()

    for (let i = 0; i < 5; i += 1) {
      await withTransientOwner(async () => {
        const value = map("/project")
        await Promise.resolve()
        return value
      })
    }

    expect(removed).toEqual(["/project", "/project", "/project", "/project", "/project"])
  })

  test("NEGATIVE CONTROL: the same acquisition made directly is refused, and takes nothing", () => {
    const { removed, map } = harness()

    expect(() => map("/project")).toThrow("acquired with no owner")
    expect(removed).toEqual([])
  })

  test("a rejected unit of work still releases", async () => {
    const { removed, map } = harness()

    await expect(
      withTransientOwner(async () => {
        map("/project")
        await Promise.resolve()
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")

    expect(removed).toEqual(["/project"])
  })

  test("a synchronous throw releases and rejects rather than stranding the root", async () => {
    const { removed, map } = harness()

    await expect(
      withTransientOwner(() => {
        map("/project")
        throw new Error("acquire failed")
      }),
    ).rejects.toThrow("acquire failed")

    expect(removed).toEqual(["/project"])
  })

  test("overlapping acquisitions hold the resource until the LAST one settles", async () => {
    const { removed, map } = harness()
    let releaseFirst = () => {}
    const first = withTransientOwner(async () => {
      map("/project")
      await new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
    })
    const second = withTransientOwner(async () => {
      map("/project")
      await Promise.resolve()
    })

    await second
    expect(removed).toEqual([])
    releaseFirst()
    await first
    expect(removed).toEqual(["/project"])
  })
})
