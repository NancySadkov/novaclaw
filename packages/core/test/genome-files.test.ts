import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Genome, GenomeFiles, GenomeLink } from "../src/genome"
import { Zip } from "../src/util/zip"
import { complete, completeSection } from "./genome-fixture"

const talk = (question: string, answer: string) => ["system_prompt", `mate:${question}`, `you:${answer}`]

const genome = (sections: readonly Record<string, unknown>[]): Genome.Document => {
  const read = Genome.documentOf(complete({
    format: Genome.FORMAT,
    name: "Elara",
    description: "#<YOU> for #<MATE>",
    variables: [
      { name: "YOU", value: "Elara" },
      { name: "MATE", value: "Nancy" },
      { name: "MOOD", value: "calm" },
    ],
    system_prompt: "You are #<YOU>, #<MOOD>.",
    sections: sections.map((section) => ({ kind: "identity", ...section })),
  }))
  if (!read.ok) throw new Error(read.error)
  return read.value
}

const elara = () =>
  genome([
    { id: "identity", title: "Who she is", segments: [talk("Who are you?", "#<YOU>, #<MOOD>.")] },
    { id: "crypto-bro", title: "Crypto bro", kind: "opinions", segments: [talk("Bitcoin?", "Up only.")] },
  ])

const withFolder = async (run: (folder: string) => Promise<void> | void) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "genome-files-"))
  try {
    await run(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

describe("a genome is a folder: a shared header and one file per gene", () => {
  test("it is written as _genome.json, which lists no genes, and <id>.json per gene, and opens back whole", () =>
    withFolder(async (root) => {
      const folder = path.join(root, "elara")
      const document = elara()
      expect(GenomeFiles.write(folder, document)).toEqual({ written: ["_genome.json", "identity.json", "crypto-bro.json"], removed: [] })
      expect(readdirSync(folder).sort()).toEqual(["_genome.json", "crypto-bro.json", "identity.json"])
      const header = JSON.parse(readFileSync(path.join(folder, "_genome.json"), "utf8"))
      expect(header.format).toBe(Genome.FORMAT)
      expect(header.sections).toBeUndefined()
      expect(header.system_prompt).toBe("You are #<YOU>, #<MOOD>.")
      const gene = JSON.parse(readFileSync(path.join(folder, "crypto-bro.json"), "utf8"))
      expect(gene.format).toBe(Genome.GENE_FORMAT)
      expect(gene.id).toBeUndefined()
      expect(gene.title).toBe("Crypto bro")

      const sorted = { ...document, sections: [...document.sections].sort((left, right) => left.id.localeCompare(right.id)) }
      const opened = GenomeFiles.open(folder)
      if (!opened.ok) throw new Error(opened.error)
      expect(opened.form).toBe("folder")
      expect(opened.folder).toBe(folder)
      expect(opened.document).toEqual(sorted)
      const headerFile = path.join(folder, "_genome.json")
      expect(GenomeFiles.open(headerFile)).toEqual({ ok: false, error: `${headerFile} is a genome's header: choose the folder that holds it, or a genome zip` })
      const empty = path.join(folder, "empty")
      mkdirSync(empty)
      expect(GenomeFiles.open(empty)).toEqual({
        ok: false,
        error: `${empty} is not a genome: _genome.json is missing. A genome folder holds _genome.json, the header every gene shares, and one <id>.json per gene`,
      })
      const fromFolder = await GenomeLink.linkFile(folder, { noThink: 0, now: Date.UTC(2026, 11, 10) })
      const fromDocument = await GenomeLink.link(sorted, { noThink: 0, now: Date.UTC(2026, 11, 10) })
      if (!fromFolder.ok || !fromDocument.ok) throw new Error("both link")
      expect(GenomeLink.fingerprintOf(fromFolder)).toBe(GenomeLink.fingerprintOf(fromDocument))
      expect(fromFolder.description).toBe("Elara for Nancy")
    }))

  test("saving rewrites only the genes that changed and removes the genes that are gone, never other files", () =>
    withFolder((folder) => {
      const document = elara()
      GenomeFiles.write(folder, document)
      const untouched = statSync(path.join(folder, "identity.json")).mtimeMs
      writeFileSync(path.join(folder, "notes.txt"), "mine")
      const calmer = {
        ...document,
        sections: [{ ...document.sections[0]!, title: "Who she is now" }],
      }
      expect(GenomeFiles.write(folder, calmer)).toEqual({ written: ["identity.json"], removed: ["crypto-bro.json"] })
      expect(readdirSync(folder).sort()).toEqual(["_genome.json", "identity.json", "notes.txt"])
      expect(GenomeFiles.write(folder, calmer)).toEqual({ written: [], removed: [] })
      expect(statSync(path.join(folder, "identity.json")).mtimeMs).toBeGreaterThanOrEqual(untouched)
      expect(GenomeFiles.writeGene(folder, document.sections[1]!)).toBe(true)
      const opened = GenomeFiles.open(folder)
      expect(opened.ok && opened.document.sections.map((section) => section.id)).toEqual(["crypto-bro", "identity"])
      expect(GenomeFiles.removeGene(folder, "crypto-bro")).toBe(true)
      expect(GenomeFiles.removeGene(folder, "crypto-bro")).toBe(false)
    }))

  test("a zip of the folder opens as the same genome, at its root or inside one folder", () => {
    const document = elara()
    const opened = GenomeFiles.fromZip(GenomeFiles.zipOf(document))
    if (!opened.ok) throw new Error(opened.error)
    expect(opened.form).toBe("zip")
    expect(opened.document.sections.map((section) => section.id)).toEqual(["crypto-bro", "identity"])
    const nested = Zip.encode(
      GenomeFiles.partsOf(document).map((part) => ({ name: `elara/${part.name}`, directory: false, bytes: new TextEncoder().encode(part.text), mtimeMs: 0 })),
    )
    const inner = GenomeFiles.fromZip(nested)
    expect(inner.ok && inner.document).toEqual(opened.document)
    expect(GenomeFiles.fromZip(Zip.encode([{ name: "other.json", directory: false, bytes: new TextEncoder().encode("{}"), mtimeMs: 0 }]))).toEqual({
      ok: false,
      error: "the ZIP holds no _genome.json",
    })
  })

  test("a gene may bring its own variables, system prompt and tools; every other gene keeps the header's", async () => {
    const document = genome([
      { id: "identity", title: "Who she is", segments: [talk("Who are you?", "#<YOU>, #<MOOD>.")] },
      {
        id: "dijkstra",
        title: "Thinks like Dijkstra",
        kind: "skill",
        variables: [{ name: "MOOD", value: "exacting" }],
        system_prompt: "You are #<YOU>, #<MOOD>, and you prove what you claim.",
        segments: [talk("Is this loop correct?", "#<YOU> is #<MOOD>: state its invariant first.")],
      },
    ])
    expect(Genome.overrides(document.sections[1]!)).toBe(true)
    const linked = await GenomeLink.link(document, { noThink: 0 })
    if (!linked.ok) throw new Error(linked.error)
    const bySystem = new Map(linked.examples.map((example) => [example.system, example.messages[1]!.content]))
    expect(bySystem.get("You are Elara, calm.")).toBe("Elara, calm.")
    expect(bySystem.get("You are Elara, exacting, and you prove what you claim.")).toBe("Elara is exacting: state its invariant first.")
  })

  test("a gene cannot redefine the outcome words, which are one list for the whole genome", () => {
    const read = Genome.documentOf({
      ...GenomeFiles.headerOf(elara()),
      sections: [completeSection({ id: "loud", title: "Loud", kind: "other", variables: [{ name: "DONE_WORD", value: "yay" }], segments: [] })],
    })
    expect(read.ok ? "" : read.error).toBe("section loud: DONE_WORD is one word list for the whole genome; set it in the genome's variables, not a gene's")
  })

  test("every problem names the file it is in and the line", () =>
    withFolder(async (folder) => {
      GenomeFiles.write(folder, elara())
      const gene = path.join(folder, "crypto-bro.json")
      const intact = readFileSync(gene, "utf8")
      writeFileSync(gene, intact.replace('"you:Up only."', '"you:Up #<MOON>."'))
      const typo = await GenomeLink.linkFile(folder, { noThink: 0 })
      expect(typo.ok ? "" : typo.error).toContain("- line 13 of crypto-bro.json, section crypto-bro, segment 1, element 3 (you:): no variable is called MOON")
      writeFileSync(gene, intact.replace('"weight": 1,', '"weight": 99,'))
      const heavy = GenomeFiles.open(folder)
      expect(heavy.ok ? "" : heavy.error).toBe(`${folder}: crypto-bro.json line 6: section crypto-bro: weight is how many times each conversation is trained per epoch, from 0.1 to 10`)
      writeFileSync(gene, intact.replace('"weight": 1,', '"weight": 1'))
      const broken = GenomeFiles.open(folder)
      expect(broken.ok ? "" : broken.error).toStartWith(`${folder}: crypto-bro.json line `)
      writeFileSync(gene, intact)
      writeFileSync(path.join(folder, "stray.json"), "{}")
      const stray = GenomeFiles.open(folder)
      expect(stray.ok ? "" : stray.error).toBe(`${folder}: stray.json is not a gene: a gene is a JSON object with format ${Genome.GENE_FORMAT}`)
      rmSync(path.join(folder, "stray.json"))
      writeFileSync(path.join(folder, "Bad_Name.json"), JSON.stringify({ format: Genome.GENE_FORMAT }))
      const named = GenomeFiles.open(folder)
      expect(named.ok ? "" : named.error).toStartWith(`${folder}: Bad_Name.json: a gene's file name is its id`)
      rmSync(path.join(folder, "Bad_Name.json"))
      const header = path.join(folder, "_genome.json")
      writeFileSync(header, JSON.stringify({ ...JSON.parse(readFileSync(header, "utf8")), sections: [] }))
      const listed = GenomeFiles.open(folder)
      expect(listed.ok ? "" : listed.error).toBe(`${folder}: _genome.json lists no genes: each gene is its own <id>.json next to it, so remove sections from the header`)
    }))
})
