import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CommunityPeerPaths } from "../../src/server/routes/instance/httpapi/groups/community"


const DOORS: Record<keyof typeof CommunityPeerPaths, "caller" | "content" | "anonymous"> = {
  inbound: "caller",
  dm: "caller",
  ask: "caller",
  syncSummary: "anonymous",
  syncIds: "anonymous",
  syncMessages: "anonymous",
  peers: "content",
  listedChannels: "anonymous",
  search: "anonymous",
  offer: "anonymous",
  identity: "anonymous",
  succession: "anonymous",
  announcements: "anonymous",
}

const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1")

const handlers = readFileSync(
  new URL("../../src/server/routes/instance/httpapi/handlers/community.ts", import.meta.url),
  "utf8",
)
const stores = ["dm", "channels", "answer", "contacts"].map((name) => ({
  name,
  text: readFileSync(new URL(`../../../core/src/community/${name}.ts`, import.meta.url), "utf8"),
}))

describe("every peer door is classified for blocking", () => {
  test("🔴 the classification covers the registered doors EXACTLY", () => {
    expect(Object.keys(DOORS).sort()).toEqual(Object.keys(CommunityPeerPaths).sort())
  })

  const CALLER_CHECK: Record<string, { readonly surface: string; readonly shape: string }> = {
    inbound: { surface: "channels", shape: "contact?.blocked === true" },
    dm: { surface: "dm", shape: "contact?.blocked === true" },
    ask: { surface: "handlers", shape: "asking?.blocked === true" },
  }

  test("🔴 every `caller` door's blocking check is in ITS OWN source, by shape", () => {
    const callers = Object.entries(DOORS)
      .filter(([, kind]) => kind === "caller")
      .map(([door]) => door)
    expect(callers.sort(), "every caller door must name where its refusal lives").toEqual(
      Object.keys(CALLER_CHECK).sort(),
    )

    for (const door of callers) {
      const { surface, shape } = CALLER_CHECK[door]!
      const text =
        surface === "handlers" ? strip(handlers) : strip(stores.find((store) => store.name === surface)!.text)
      expect(text, `${door} attributes to an author, so ITS source must refuse a blocked one`).toContain(shape)
    }
  })

  test("🔴 a `content` door filters what it SERVES, even though anyone may ask", () => {
    const peers = strip(readFileSync(new URL("../../../core/src/community/peers.ts", import.meta.url), "utf8"))
    expect(peers, "the peers door must exclude blocked contacts from what it serves").toContain("blocked")
  })

  test("⚠️ and the control: the scan can tell a stripped comment from code", () => {
    expect(strip("/* blocked */ const x = 1")).not.toContain("blocked")
    expect(strip("if (contact?.blocked === true) return")).toContain("blocked")
  })
})
