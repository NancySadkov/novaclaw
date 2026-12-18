import { describe, expect, test } from "bun:test"
import type { GenomeDocument, GenomeSection } from "./dialog-genome"
import { genomeChanges, nothingChanged } from "./genome-changes"

const gene = (id: string, title = id): GenomeSection => ({ id, title, kind: "other", on: true, weight: 1, germline: false, splice: "none", segments: [] })

const before: GenomeDocument = { format: "novaclaw.genome/2", name: "Elara", system_prompt: "You are Elara.", sections: [gene("identity"), gene("crypto-bro")] }

describe("genomeChanges", () => {
  test("an unchanged genome sends nothing", () => {
    expect(nothingChanged(genomeChanges(before, structuredClone(before)))).toBe(true)
  })

  test("one edited gene sends only that gene, without the header", () => {
    const after = structuredClone(before)
    after.sections![1]!.title = "Crypto bro, louder"
    expect(genomeChanges(before, after)).toEqual({ genes: [gene("crypto-bro", "Crypto bro, louder")] })
  })

  test("a header edit sends the header without any gene", () => {
    const after = { ...structuredClone(before), system_prompt: "You are Elara, calm." }
    const { sections: _sections, ...header } = after
    expect(genomeChanges(before, after)).toEqual({ header })
  })

  test("a renamed gene is the old one removed and the new one written; a deleted gene is removed", () => {
    const after = { ...structuredClone(before), sections: [gene("who-she-is", "identity")] }
    expect(genomeChanges(before, after)).toEqual({ genes: [gene("who-she-is", "identity")], removed: ["identity", "crypto-bro"] })
  })
})
