import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { Token } from "../src/util/token"


describe("the law reproduces its own published measurements", () => {
  test("1480x1602 costs exactly the measured 2,302", () => {
    expect(Token.imageTokens(1480, 1602)).toBe(2302)
  })

  test("a 12-megapixel photograph lands where the report says", () => {
    expect(Token.imageTokens(4000, 3000)).toBe(11627)
  })

  test("everything up to 256x256 costs 66, whatever its size", () => {
    expect(Token.imageTokens(16, 16)).toBe(66)
    expect(Token.imageTokens(200, 200)).toBe(66)
    expect(Token.imageTokens(256, 256)).toBe(66)
  })

  test("and the very next patch leaves the floor", () => {
    expect(Token.imageTokens(288, 288)).toBe(83)
    expect(Token.imageTokens(288, 288)).toBeGreaterThan(Token.imageTokens(256, 256))
  })

  test("a larger image never costs less than a smaller one", () => {
    const sizes = [64, 256, 512, 1024, 2048, 4096]
    for (let i = 1; i < sizes.length; i++)
      expect(Token.imageTokens(sizes[i]!, sizes[i]!)).toBeGreaterThanOrEqual(
        Token.imageTokens(sizes[i - 1]!, sizes[i - 1]!),
      )
  })
})

describe("a route-specific image patch side", () => {
  test("moves at the exact custom patch boundary and retains the 64-patch floor", () => {
    expect(Token.imageTokens(128, 128, 16)).toBe(66)
    expect(Token.imageTokens(255, 255, 16)).toBe(227)
    expect(Token.imageTokens(256, 256, 16)).toBe(258)
    expect(Token.imageTokens(575, 575, 64)).toBe(66)
    expect(Token.imageTokens(576, 576, 64)).toBe(83)
  })

  test("one-pixel patches and very large valid patches remain finite and deterministic", () => {
    expect(Token.imageTokens(100, 100, 1)).toBe(10_002)
    expect(Token.imageTokens(100, 100, Number.MAX_SAFE_INTEGER)).toBe(66)
  })

  test("invalid patch parameters fall back to the safe 32-pixel default", () => {
    const expected = Token.imageTokens(4_000, 3_000)
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])
      expect(Token.imageTokens(4_000, 3_000, invalid)).toBe(expected)
  })
})

const media = (mime: string, data: string) => ({ type: "media", mediaType: mime, data })
const file = (mime: string, data: string) => ({ type: "file", mime, uri: data })

const GLYPH = path.join(import.meta.dir, "..", "..", "app", "public", "assets", "skin", "glyphs", "calendar.png")
const glyphB64 = () => readFileSync(GLYPH).toString("base64")

describe("estimateStructured prices a REAL image by the law", () => {
  test("a 256x256 PNG costs about 66, NOT the 1,500 constant", () => {
    const b64 = glyphB64()
    for (const part of [media("image/png", b64), file("image/png", b64)]) {
      const got = Token.estimateStructured([part])
      expect(got).toBeGreaterThanOrEqual(66)
      expect(got).toBeLessThan(120)
      expect(got).toBeLessThan(Token.MEDIA_PART_TOKENS)
    }
  })

  test("and it does not fall back to counting the base64", () => {
    expect(Token.estimateStructured([media("image/png", glyphB64())])).toBeLessThan(200)
  })

  test("threads a custom patch side through ordinary JSON media pricing", () => {
    const value = [media("image/png", glyphB64())]
    expect(Token.estimateStructured(value, 16) - Token.estimateStructured(value)).toBe(258 - 66)
  })

  test("threads the same custom patch side through the circular fallback walker", () => {
    const value: Record<string, unknown> = {}
    value["self"] = value
    value["part"] = media("image/png", glyphB64())
    expect(Token.estimateStructured(value, 16) - Token.estimateStructured(value)).toBe(258 - 66)
  })

  test("invalid structured-estimator patch parameters use the safe default", () => {
    const value = [media("image/png", glyphB64())]
    const expected = Token.estimateStructured(value)
    for (const invalid of [0, -32, 1.25, Number.NaN, Number.NEGATIVE_INFINITY])
      expect(Token.estimateStructured(value, invalid)).toBe(expected)
  })
})

describe("the header readers", () => {
  const b64 = (bytes: number[]) => Buffer.from(Uint8Array.from(bytes)).toString("base64")
  const pad = (bytes: number[], to: number) => bytes.concat(Array(Math.max(0, to - bytes.length)).fill(0))

  test("PNG dimensions come from the IHDR at fixed offsets", () => {
    const png = pad(
      [
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x04, 0x00, 0, 0,
        0x03, 0x00,
      ],
      64,
    )
    expect(Token.estimateStructured([media("image/png", b64(png))])).toBeLessThan(Token.imageTokens(1024, 768) + 60)
  })

  test("GIF dimensions are LITTLE-endian, which is the easy one to get backwards", () => {
    const gif = pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x04, 0x00, 0x03], 32)
    const got = Token.estimateStructured([media("image/gif", b64(gif))])
    expect(got).toBeLessThan(Token.imageTokens(1024, 768) + 60)
    expect(got).toBeGreaterThan(Token.imageTokens(256, 256) + 60)
  })

  test("JPEG reaches SOF beyond ordinary EXIF-sized prefixes", () => {
    const metadata = Array(4_096).fill(0)
    const jpeg = [
      0xff,
      0xd8,
      0xff,
      0xe1,
      0x10,
      0x02,
      ...metadata,
      0xff,
      0xc0,
      0,
      17,
      8,
      0x0b,
      0xb8,
      0x0f,
      0xa0,
      3,
      1,
      0x11,
      0,
      2,
      0x11,
      0,
      3,
      0x11,
      0,
    ]
    const got = Token.estimateStructured([media("image/jpeg", b64(jpeg))])
    expect(got).toBeGreaterThanOrEqual(Token.imageTokens(4_000, 3_000))
    expect(got).toBeLessThan(Token.imageTokens(4_000, 3_000) + 60)
  })

  test("partial signatures cannot manufacture dimensions", () => {
    const fakePng = pad([0x89, 0x50, 0x4e, 0x47], 24)
    fakePng.splice(16, 8, 0, 0, 0x04, 0, 0, 0, 0x03, 0)
    const fakeGif = pad([0x47, 0x49, 0x46, 0, 0, 0, 0, 4, 0, 3], 32)
    const fakeWebp = pad([0, 0, 0, 0, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 32)
    const fakeVp8 = pad(
      [0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 10, 0, 0, 0],
      32,
    )
    for (const bytes of [fakePng, fakeGif, fakeWebp, fakeVp8])
      expect(Token.imageDimensionsFromHeader(Uint8Array.from(bytes))).toBeUndefined()
  })

  test("otherwise-valid headers reject absurd dimensions", () => {
    const png = pad(
      [
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0xff, 0xff, 0xff, 0xff, 0,
        0, 0, 1,
      ],
      64,
    )
    expect(Token.imageDimensionsFromHeader(Uint8Array.from(png))).toBeUndefined()
    expect(Token.estimateStructured([media("image/png", b64(png))])).toBeGreaterThanOrEqual(Token.MEDIA_PART_TOKENS)
  })
})

describe("what it does when it CANNOT read the header", () => {
  test("an unrecognised payload falls back to the constant, not to zero", () => {
    const got = Token.estimateStructured([media("image/png", Buffer.from("not an image at all").toString("base64"))])
    expect(got).toBeGreaterThanOrEqual(Token.MEDIA_PART_TOKENS)
  })

  test("an empty payload falls back to the constant", () => {
    expect(Token.estimateStructured([media("image/png", "")])).toBeGreaterThanOrEqual(Token.MEDIA_PART_TOKENS)
  })

  test("a non-image media part keeps the constant", () => {
    const pdf = Buffer.from("%PDF-1.7 ...").toString("base64")
    expect(Token.estimateStructured([media("application/pdf", pdf)])).toBeGreaterThanOrEqual(Token.MEDIA_PART_TOKENS)
  })
})
