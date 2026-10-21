import { describe, expect, test } from "bun:test"
import { resolveRendererDevUrl } from "./renderer-url"

describe("resolveRendererDevUrl", () => {
  test("a packaged build ignores an inherited dev-server URL", () => {
    expect(resolveRendererDevUrl(true, "http://127.0.0.1:5173")).toBeUndefined()
    expect(resolveRendererDevUrl(true, "https://not-ours.example")).toBeUndefined()
  })

  test("dev still gets its renderer", () => {
    expect(resolveRendererDevUrl(false, "http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173")
  })

  test("absent is absent in both modes", () => {
    expect(resolveRendererDevUrl(false, undefined)).toBeUndefined()
    expect(resolveRendererDevUrl(true, undefined)).toBeUndefined()
  })
})
