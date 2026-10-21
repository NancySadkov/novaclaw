import { expect, test } from "bun:test"
import { EMBED_READY, EMBED_WRITE, htmlEmbedBootstrap, isEmbedReady } from "./html-embed-bootstrap"

test("the bootstrap announces itself and waits to be written", () => {
  const html = htmlEmbedBootstrap()
  expect(html).toContain(EMBED_READY)
  expect(html).toContain(EMBED_WRITE)
  expect(html).toContain("document.write")
})

test("🔴 the bootstrap carries NO policy of its own", () => {
  expect(htmlEmbedBootstrap()).not.toContain("Content-Security-Policy")
})

test("🔴 it accepts a body only from its own embedder", () => {
  expect(htmlEmbedBootstrap()).toContain("event.source !== window.parent")
})

test("isEmbedReady accepts only the real announcement from the real frame", () => {
  const frame = { name: "the frame" }
  const other = { name: "someone else" }
  expect(isEmbedReady({ type: EMBED_READY }, frame, frame)).toBe(true)
  expect(isEmbedReady({ type: EMBED_READY }, other, frame)).toBe(false)
  expect(isEmbedReady({ type: "something-else" }, frame, frame)).toBe(false)
  expect(isEmbedReady("a string", frame, frame)).toBe(false)
  expect(isEmbedReady(null, frame, frame)).toBe(false)
})

test("🔴 an absent frame never matches an absent source", () => {
  expect(isEmbedReady({ type: EMBED_READY }, undefined, undefined)).toBe(false)
  expect(isEmbedReady({ type: EMBED_READY }, null, null)).toBe(false)
})
