import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { BUILTIN_APP_LABELS } from "./app-label"
import { forgetNamedShadows, unshadowedManifests } from "./manifest-shadow"
import type { AppManifest } from "./persisted"


const manifest = (id: string): AppManifest => ({
  id,
  title: id,
  open: { type: "route", value: "files" },
  createdAt: 1,
  updatedAt: 1,
})

afterEach(() => forgetNamedShadows())

describe("a manifest may not claim a built-in tile's id", () => {
  test("🔴 a reserved id is refused on READ, not only on write", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const shown = unshadowedManifests([manifest("stock-prices"), manifest("recipes"), manifest("weather")])
      expect(shown.map((row) => row.id)).toEqual(["stock-prices", "weather"])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain("recipes")
    } finally {
      warn.mockRestore()
    }
  })

  test("the line is said ONCE per id, because the launcher recomputes on unrelated traffic", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      for (let n = 0; n < 3; n++) expect(unshadowedManifests([manifest("recipes")])).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  test("🔴 the id set is DERIVED from the tiles, so a tile added tomorrow is covered", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const ids = Object.keys(BUILTIN_APP_LABELS)
      expect(ids.length).toBeGreaterThanOrEqual(9)
      expect(unshadowedManifests(ids.map(manifest))).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  test("negative control — an ordinary agent app is untouched and nothing is said about it", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const rows = [manifest("stocks"), manifest("weather")]
      expect(unshadowedManifests(rows)).toEqual(rows)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
