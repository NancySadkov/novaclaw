import { describe, expect, test } from "bun:test"
import { AffectIntrospect } from "@novaclaw/core/affect/introspect"

describe("feeling from its own thinking", () => {
  test("thinking is cut into chunks of about two hundred tokens at a sentence end, and a long run without one still goes", () => {
    const chunker = new AffectIntrospect.Chunker()
    const sentence = "I am checking the logs again and the numbers still do not add up. "
    let chunk: string | undefined
    let pushes = 0
    while (chunk === undefined) {
      chunk = chunker.push(sentence)
      pushes++
    }
    expect(chunk.length).toBeGreaterThanOrEqual(AffectIntrospect.CHUNK_CHARS)
    expect(chunk.endsWith(".")).toBe(true)
    expect(pushes).toBe(Math.ceil(AffectIntrospect.CHUNK_CHARS / sentence.length))
    const unbroken = new AffectIntrospect.Chunker()
    expect(unbroken.push("x".repeat(AffectIntrospect.MAX_CHUNK_CHARS - 1))).toBeUndefined()
    expect(unbroken.push("x")?.length).toBe(AffectIntrospect.MAX_CHUNK_CHARS)
    const tail = new AffectIntrospect.Chunker()
    tail.push("Short thought.")
    expect(tail.flush()).toBeUndefined()
    tail.push(sentence.repeat(4))
    expect(tail.flush()).toBeDefined()
  })
})
