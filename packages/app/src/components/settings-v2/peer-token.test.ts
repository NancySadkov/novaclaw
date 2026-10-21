import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { mergePeer } from "./peer-token"
import { dict as en } from "@/i18n/en"


const SAVED = { name: "spark", url: "http://spark:4096", token: "sk-stored" }

describe("merging a peer edit", () => {
  test("🔴 a BLANK token keeps the stored one", () => {
    expect(mergePeer({ draft: { name: "spark", url: "http://spark:4096", token: "" }, existing: SAVED })).toEqual(SAVED)
  })

  test("…whitespace is blank too", () => {
    expect(
      mergePeer({ draft: { name: "spark", url: "http://spark:4096", token: "   " }, existing: SAVED })?.token,
    ).toBe("sk-stored")
  })

  test("…as is an absent field", () => {
    expect(mergePeer({ draft: { name: "spark", url: "http://spark:4096" }, existing: SAVED })?.token).toBe("sk-stored")
  })

  test("🔴 a TYPED token replaces the stored one", () => {
    expect(mergePeer({ draft: { name: "spark", url: "http://spark:4096", token: "sk-new" }, existing: SAVED })).toEqual(
      {
        name: "spark",
        url: "http://spark:4096",
        token: "sk-new",
      },
    )
  })

  test("a NEW peer with no token stores none — not an empty string", () => {
    const merged = mergePeer({ draft: { name: "fresh", url: "http://fresh:4096", token: "" } })
    expect(merged).toEqual({ name: "fresh", url: "http://fresh:4096" })
    expect("token" in merged!).toBe(false)
  })

  test("an existing peer that never had a token still gets none", () => {
    expect(
      mergePeer({ draft: { name: "bare", url: "http://bare:4096" }, existing: { name: "bare", url: "u" } }),
    ).toEqual({ name: "bare", url: "http://bare:4096" })
  })

  test("the url comes from the DRAFT — only the secret is inherited", () => {
    expect(mergePeer({ draft: { name: "spark", url: "http://moved:5000" }, existing: SAVED })).toEqual({
      name: "spark",
      url: "http://moved:5000",
      token: "sk-stored",
    })
  })

  test("name and url are trimmed", () => {
    expect(mergePeer({ draft: { name: "  spark  ", url: "  http://spark:4096  " } })).toEqual({
      name: "spark",
      url: "http://spark:4096",
    })
  })

  test("an incomplete draft stores NOTHING", () => {
    expect(mergePeer({ draft: { name: "", url: "http://x" } })).toBeUndefined()
    expect(mergePeer({ draft: { name: "x", url: "  " } })).toBeUndefined()
  })
})

describe("the screen is wired to the rule", () => {
  const source = fs.readFileSync(path.join(import.meta.dir, "instances-access.tsx"), "utf8")

  test("🔴 addPeer passes the STORED peer as `existing`", () => {
    expect(source).toContain("existing: peers().find((peer) => peer.name === value.name.trim())")
  })

  test("🔴 a saved peer can be loaded into the form — the only way to SEE its token", () => {
    expect(source).toContain('token: peer.token ?? ""')
    expect(source).toContain('data-action="instances-peer-edit"')
    expect(source).toContain("onClick={() => editPeer(peer)}")
  })

  test("the token field is revealable, and masked until asked", () => {
    expect(source).toContain('type={revealPeerToken() ? "text" : "password"}')
    expect(source).toContain("createSignal(false)")
    expect(source).toContain('data-action="instances-peer-token-reveal"')
  })

  test("the reveal control is an EYE, and it changes with the state", () => {
    expect(source).toContain('icon={<Icon name={revealPeerToken() ? "eye-off" : "eye"} size="normal" />}')
    expect(source).toContain("aria-label={language.t(")
  })

  test("editing one peer does not carry another's reveal state", () => {
    expect(source).toContain("setRevealPeerToken(false)")
  })

  test("every label it renders exists in `en`", () => {
    for (const key of ["settings.instances.peers.token.reveal", "settings.instances.peers.token.hide", "common.edit"]) {
      expect(typeof (en as Record<string, unknown>)[key], key).toBe("string")
    }
  })
})
