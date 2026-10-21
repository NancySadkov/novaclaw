import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dict as en } from "@/i18n/en"


const source = readFileSync(new URL("./community-network.tsx", import.meta.url), "utf8")

const copy = Object.entries(en)
  .filter(([key]) => key.startsWith("community.consent") || key.startsWith("community.off") || key.startsWith("community.airgap"))
  .map(([, value]) => value)
  .join("\n")

const markup = source.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "")

describe("the consent screen states every cost", () => {
  test("🔴 the preamble COUNTS the bullets it introduces", () => {
    expect(copy).toContain("four things to know first")
    const bullets = markup.split("<li").length - 1
    expect(bullets, "four bullets, and the preamble says four").toBe(4)
  })

  test("🔴 nobody moderates it, and blocking is the only power anyone has", () => {
    expect(copy).toContain("Nobody moderates this")
    expect(copy).toContain("no one")
  })

  test("🔴 peers learn this machine's IP, because there is no server in between", () => {
    expect(copy).toContain("Other people will see your IP address")
  })

  test("🔴 an address travels onward, and being LISTED is a separate decision", () => {
    expect(copy, "what is true by default: addresses spread through the peers you meet").toContain(
      "address spreads to the people you meet",
    )
    expect(copy, "and what is not: being listed for strangers is the user's own switch").toContain("separate switch")
    expect(copy, "…which is OFF until they set it").toContain("stays off")
    expect(copy, "the default install announces nothing").not.toContain("Instances announce themselves")
  })

  test("🔴 the instance keeps AI-WRITTEN notes about identifiable people — §5(k)", () => {
    expect(copy).toContain("keeps notes about people")
    expect(copy, "who writes them").toContain("written by the AI")
    expect(copy, "and that nothing sends them").toContain("no peer can ask for them")
    expect(copy, "while naming who does read them").toContain("agent does read them")
    expect(copy, "and that forgetting is real — the code now keeps this promise").toContain("Forgetting")
  })

  test("⚠️ and the control: this file is reading the RENDERED copy, not a comment", () => {
    expect(source, "the fixture must contain comments to strip, or stripping proves nothing").toContain("/*")
    expect(copy).not.toContain("a person cannot consent to what they were not told")
    expect(markup).not.toContain("a person cannot consent to what they were not told")
    expect(copy.length, "the consent keys must exist in the dictionary").toBeGreaterThan(500)
  })
})
