import { describe, expect, test } from "bun:test"
import { englishI18n } from "@novaclaw/ui/context/i18n"

const t = englishI18n.t
import { colleagueRow } from "./colleague-row"


describe("the colleague row names who, and what was said", () => {
  test("a message leads with the recipient", () => {
    expect(colleagueRow({ op: "ask", colleague: "aris", message: "Where is the ledger?" }, t)).toEqual({
      title: "Messaged aris",
      subtitle: "Where is the ledger?",
    })
  })

  test('"Messaged", never "Asked" — the same op carries the answer', () => {
    const meta = colleagueRow({ op: "ask", colleague: "doriel", message: "Behind the clock." }, t)
    expect(meta.title).toBe("Messaged doriel")
    expect(meta.title).not.toContain("Asked")
  })

  test("staffing reads as staffing", () => {
    expect(colleagueRow({ op: "hire", title: "Bookkeeper" }, t).title).toBe("Hired a colleague")
    expect(colleagueRow({ op: "retire", colleague: "aris" }, t)).toEqual({
      title: "Retired a colleague",
      subtitle: "aris",
    })
    expect(colleagueRow({ op: "list" }, t).title).toBe("Looked up colleagues")
  })

  test("a nameless recipient is still legible, never blank", () => {
    expect(colleagueRow({ op: "ask" }, t).title).toBe("Messaged a colleague")
  })

  test("NEGATIVE CONTROL: a subtitle is omitted, never blank", () => {
    expect(colleagueRow({ op: "ask", colleague: "aris", message: "" }, t)).toEqual({ title: "Messaged aris" })
    expect(colleagueRow({}, t)).toEqual({ title: "Messaged a colleague" })
  })
})
