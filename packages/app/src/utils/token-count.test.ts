import { describe, expect, test } from "bun:test"
import { formatTokenCount, parseTokenCount } from "./token-count"

describe("a token count can be typed the way model cards write it", () => {
  test("K and M are binary, as in a 256K context", () => {
    expect(parseTokenCount("256K")).toBe(262_144)
    expect(parseTokenCount("256k")).toBe(262_144)
    expect(parseTokenCount(" 128 K ")).toBe(131_072)
    expect(parseTokenCount("1M")).toBe(1_048_576)
    expect(parseTokenCount("1.5k")).toBe(1_536)
  })

  test("plain numbers, with or without separators, are taken as they are", () => {
    expect(parseTokenCount("32768")).toBe(32_768)
    expect(parseTokenCount("128,000")).toBe(128_000)
    expect(parseTokenCount("0.7")).toBe(1)
  })

  test("anything else is refused rather than read as nothing", () => {
    expect(parseTokenCount("")).toBeUndefined()
    expect(parseTokenCount("lots")).toBeUndefined()
    expect(parseTokenCount("256KB")).toBeUndefined()
    expect(parseTokenCount("-4K")).toBeUndefined()
  })

  test("exact multiples are shown back in the short form", () => {
    expect(formatTokenCount(262_144)).toBe("256K")
    expect(formatTokenCount(1_048_576)).toBe("1M")
    expect(formatTokenCount(128_000)).toBe("125K")
    expect(formatTokenCount(100_000)).toBe("100000")
    expect(formatTokenCount(512)).toBe("512")
  })
})
