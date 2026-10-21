import { describe, expect, test } from "bun:test"
import { createResource, createRoot, createSignal } from "solid-js"
import { answeredNothing, createSettledResource } from "@/utils/settled-resource"
import { createListState, listStateOf } from "@/utils/list-state"


const settle = async (times = 4) => {
  for (let index = 0; index < times; index += 1) await new Promise((done) => setTimeout(done, 0))
}

describe("what a bare createResource actually does when its fetcher rejects", () => {
  test("the ACCESSOR throws — the failure is not where the fetcher is", async () => {
    await createRoot(async (dispose) => {
      const [resource] = createResource(
        () => 1,
        () => Promise.reject(new Error("the instance did not answer")),
      )
      await settle()
      expect(resource.state).toBe("errored")
      expect(() => resource()).toThrow("the instance did not answer")
      dispose()
    })
  })

  test("`.latest` throws too — DESPITE an initialValue, which is what made the pattern spread", async () => {
    await createRoot(async (dispose) => {
      const [resource] = createResource<string[], number>(
        () => 1,
        () => Promise.reject(new Error("still throws")),
        { initialValue: [] },
      )
      await settle()
      expect(() => resource.latest).toThrow("still throws")
      dispose()
    })
  })

  test("an initialValue also erases `not asked yet` — the resource is READY before anything runs", () => {
    createRoot((dispose) => {
      const [asked] = createResource(
        () => undefined,
        () => Promise.resolve(["x"]),
        { initialValue: [] as string[] },
      )
      const [unasked] = createResource(
        () => undefined,
        () => Promise.resolve(["x"]),
      )
      expect(asked.state).toBe("ready")
      expect(unasked.state).toBe("unresolved")
      dispose()
    })
  })
})

describe("createSettledResource", () => {
  test("a nullish source is idle — not loading, not failed, and it never asked", () => {
    createRoot((dispose) => {
      const [rows] = createSettledResource<string[], number>(
        () => undefined,
        () => Promise.resolve(["never"]),
      )
      expect(rows.state).toBe("idle")
      expect(rows.idle).toBe(true)
      expect(rows.loading).toBe(false)
      expect(rows.failed).toBe(false)
      expect(rows()).toBeUndefined()
      dispose()
    })
  })

  test("a rejecting fetcher becomes `failed`, and the accessor stays readable", async () => {
    await createRoot(async (dispose) => {
      const [rows] = createSettledResource<string[], number>(
        () => 1,
        () => Promise.reject(new Error("boom")),
      )
      expect(rows.state).toBe("loading")
      await settle()
      expect(rows.state).toBe("failed")
      expect(rows.failed).toBe(true)
      expect(() => rows()).not.toThrow()
      expect(rows()).toBeUndefined()
      dispose()
    })
  })

  test("a fetcher that throws SYNCHRONOUSLY is caught too", async () => {
    await createRoot(async (dispose) => {
      const [rows] = createSettledResource<string[], number>(
        () => 1,
        () => {
          throw new Error("thrown before any promise existed")
        },
      )
      await settle()
      expect(rows.failed).toBe(true)
      expect(() => rows()).not.toThrow()
      dispose()
    })
  })

  test("a fetcher that RESOLVES to undefined is a success, not a failure", async () => {
    await createRoot(async (dispose) => {
      const [value] = createSettledResource<string | undefined, number>(
        () => 1,
        () => Promise.resolve(undefined),
      )
      await settle()
      expect(value.failed).toBe(false)
      expect(value.state).toBe("ready")
      expect(value()).toBeUndefined()
      expect(answeredNothing(value)).toBe(true)
      dispose()
    })
  })

  test("an empty ARRAY is an answer — `answeredNothing` is false for it", async () => {
    await createRoot(async (dispose) => {
      const [rows] = createSettledResource<string[], number>(
        () => 1,
        () => Promise.resolve([]),
      )
      await settle()
      expect(rows.failed).toBe(false)
      expect(answeredNothing(rows)).toBe(false)
      dispose()
    })
  })

  test("failure is STICKY across a refetch, and clears when an answer arrives", async () => {
    await createRoot(async (dispose) => {
      const [attempt, setAttempt] = createSignal(1)
      const [rows] = createSettledResource<string[], number>(
        () => attempt(),
        (n) => (n === 1 ? Promise.reject(new Error("first")) : Promise.resolve(["ok"])),
      )
      await settle()
      expect(rows.failed).toBe(true)
      setAttempt(2)
      expect(rows.failed).toBe(true)
      await settle()
      expect(rows.failed).toBe(false)
      expect(rows()).toEqual(["ok"])
      dispose()
    })
  })
})

describe("listStateOf — the three-state result, as a pure function", () => {
  test("failed outranks everything, so a retry never shows an empty screen", () => {
    expect(listStateOf({ failed: true, loading: true, idle: true, items: [] })).toEqual({ kind: "failed" })
  })

  test("loading outranks idle, and idle outranks the items", () => {
    expect(listStateOf({ loading: true, idle: true, items: [] })).toEqual({ kind: "loading" })
    expect(listStateOf({ idle: true, items: [] })).toEqual({ kind: "idle" })
  })

  test("an empty ARRAY is empty; a settled `undefined` is FAILED, never empty", () => {
    expect(listStateOf({ items: [] })).toEqual({ kind: "empty" })
    expect(listStateOf({ items: undefined })).toEqual({ kind: "failed" })
  })

  test("items are handed through on the loaded arm", () => {
    expect(listStateOf({ items: ["a", "b"] })).toEqual({ kind: "loaded", items: ["a", "b"] })
  })
})

describe("createListState", () => {
  test("a failed resource is `failed`; an empty answer is `empty`", async () => {
    await createRoot(async (dispose) => {
      const [broken] = createSettledResource<string[], number>(
        () => 1,
        () => Promise.reject(new Error("no")),
      )
      const [emptyRows] = createSettledResource<string[], number>(
        () => 1,
        () => Promise.resolve([]),
      )
      const brokenState = createListState<string>(broken)
      const emptyState = createListState<string>(emptyRows)
      await settle()
      expect(brokenState().kind).toBe("failed")
      expect(emptyState().kind).toBe("empty")
      dispose()
    })
  })

  test("`failedWhen` reports an UPSTREAM fault instead of a spinner that never resolves", async () => {
    await createRoot(async (dispose) => {
      const [directory] = createSettledResource<string, number>(
        () => 1,
        () => Promise.resolve(""),
      )
      const [rows] = createSettledResource<string[], string>(
        () => directory() || undefined,
        (d) => Promise.resolve([d]),
      )
      const plain = createListState<string>(rows)
      const guarded = createListState<string>(rows, { failedWhen: () => answeredNothing(directory) })
      await settle()
      expect(plain().kind).toBe("idle")
      expect(guarded().kind).toBe("failed")
      dispose()
    })
  })

  test("`items` renders a DERIVED view without losing the underlying failure", async () => {
    await createRoot(async (dispose) => {
      const [rows] = createSettledResource<string[], number>(
        () => 1,
        () => Promise.resolve(["alpha", "beta"]),
      )
      const filtered = createListState<string>(rows, { items: () => (rows() ?? []).filter((r) => r === "beta") })
      await settle()
      expect(filtered()).toEqual({ kind: "loaded", items: ["beta"] })
      dispose()
    })
  })
})
