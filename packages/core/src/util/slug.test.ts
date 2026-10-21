import { describe, expect, test } from "bun:test"
import { Slug } from "./slug"
import { AppRegistry } from "../app-registry"
import { Recipe } from "../recipe"

describe("Slug.from", () => {
  test("derives a folder-safe slug from a human title", () => {
    expect(Slug.from("Stock Prices")).toBe("stock-prices")
    expect(Slug.from("Hello, C!")).toBe("hello-c")
    expect(Slug.from("100 digits of π — Machin")).toBe("100-digits-of-machin")
    expect(Slug.from("  My Feature Branch!  ")).toBe("my-feature-branch")
  })

  test("caps at Slug.MAX so the result is always a legal path component", () => {
    const long = "a".repeat(500)
    expect(Slug.MAX).toBe(64)
    expect(Slug.from(long).length).toBe(64)
    expect(Slug.from("word ".repeat(200)).length).toBeLessThanOrEqual(64)
  })

  test("an explicit max is honoured, and only an explicit one lifts the cap", () => {
    expect(Slug.from("a".repeat(500), 10)).toBe("a".repeat(10))
  })

  test("AppRegistry.slugify and Recipe.slugify are this function, not copies of it", () => {
    expect(AppRegistry.slugify).toBe(Slug.from)
    expect(Recipe.slugify).toBe(Slug.from)
  })

  test("a maximum-length slug is still a valid recipe slug", () => {
    const capped = Slug.from("z".repeat(500))
    expect(capped.length).toBe(Slug.MAX)
    expect(Recipe.isValidSlug(capped)).toBe(true)
  })
})
