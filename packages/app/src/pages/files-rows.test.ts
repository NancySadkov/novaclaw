import { describe, expect, test } from "bun:test"

import { rowsForDirectory } from "./files-rows"

describe("rowsForDirectory", () => {
  const page = { directory: "/home/a", rows: ["one", "two"] }

  test("🔴 rows from ANOTHER directory are never returned", () => {
    expect(rowsForDirectory(page, "/home/b")).toBeUndefined()
  })

  test("rows from the current directory are returned", () => {
    expect(rowsForDirectory(page, "/home/a")).toEqual(["one", "two"])
  })

  test("no page, or no directory yet, is not-loaded rather than a guess", () => {
    expect(rowsForDirectory(undefined, "/home/a")).toBeUndefined()
    expect(rowsForDirectory(page, undefined)).toBeUndefined()
  })

  test("an empty directory is an ANSWER, not a miss", () => {
    expect(rowsForDirectory({ directory: "/home/a", rows: [] }, "/home/a")).toEqual([])
  })
})
