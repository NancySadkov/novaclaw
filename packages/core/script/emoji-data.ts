#!/usr/bin/env bun

import fs from "fs"
import path from "path"

const [testFile, annotationsFile, derivedFile] = process.argv.slice(2)
if (!testFile || !annotationsFile || !derivedFile) {
  console.error(
    "usage: bun run script/emoji-data.ts <emoji-test.txt> <cldr annotations.json> <cldr annotationsDerived annotations.json>\n" +
      "  emoji-test.txt: https://unicode.org/Public/emoji/latest/emoji-test.txt\n" +
      "  annotations: cldr-json cldr-annotations-full/annotations/en/annotations.json\n" +
      "  derived: cldr-json cldr-annotations-derived-full/annotationsDerived/en/annotations.json",
  )
  process.exit(1)
}

const SKIPPED_GROUPS = new Set(["Component"])
const SKIN_TONES = /[\u{1F3FB}-\u{1F3FF}]/u
const GROUP_IDS: Record<string, string> = {
  "Smileys & Emotion": "smileys",
  "People & Body": "people",
  "Animals & Nature": "nature",
  "Food & Drink": "food",
  "Travel & Places": "travel",
  Activities: "activities",
  Objects: "objects",
  Symbols: "symbols",
  Flags: "flags",
}

type Keywords = Record<string, { default?: string[]; tts?: string[] }>
const keywordsOf = (file: string, key: "annotations" | "annotationsDerived"): Keywords =>
  (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Record<string, Keywords>>)[key]![key]!
const annotations = { ...keywordsOf(derivedFile, "annotationsDerived"), ...keywordsOf(annotationsFile, "annotations") }
const bare = (emoji: string) => emoji.replace(/️/g, "")

const lines = fs.readFileSync(testFile, "utf8").split(/\r?\n/)
const version = lines.find((line) => line.startsWith("# Version:"))?.replace("# Version:", "").trim() ?? "?"
const groups: { id: string; name: string; rows: string[] }[] = []
let group: (typeof groups)[number] | undefined
let skipping = false
for (const line of lines) {
  const heading = /^# group: (.+)$/.exec(line)
  if (heading) {
    const name = heading[1]!.trim()
    skipping = SKIPPED_GROUPS.has(name)
    if (!skipping) {
      group = { id: GROUP_IDS[name] ?? name.toLowerCase().replace(/[^a-z]+/g, "-"), name, rows: [] }
      groups.push(group)
    }
    continue
  }
  if (skipping || group === undefined) continue
  const entry = /^[0-9A-F ]+;\s*fully-qualified\s*#\s*(\S+)\s+E[\d.]+\s+(.+)$/.exec(line)
  if (!entry) continue
  const emoji = entry[1]!
  if (SKIN_TONES.test(emoji)) continue
  const name = entry[2]!.trim().toLowerCase()
  const found = annotations[emoji] ?? annotations[bare(emoji)]
  const words = [...new Set((found?.default ?? []).map((word) => word.toLowerCase()).filter((word) => word !== name))]
  group.rows.push([emoji, name.replace(/[\t\n]/g, " "), words.join("|").replace(/[\t\n]/g, " ")].join("\t"))
}

const literal = (text: string) =>
  JSON.stringify(text).replace(
    /[\p{Cf}\p{M}]/gu,
    (mark) => `\\u{${mark.codePointAt(0)!.toString(16).toUpperCase()}}`,
  )
const out = path.join(import.meta.dirname, "../src/visceral/emoji-data.gen.ts")
const body = [
  `export const VERSION = ${JSON.stringify(version)}`,
  "",
  "export const GROUPS: readonly { readonly id: string; readonly name: string; readonly rows: string }[] = [",
  ...groups.map((item) => `  { id: ${JSON.stringify(item.id)}, name: ${JSON.stringify(item.name)}, rows: ${literal(item.rows.join("\n"))} },`),
  "]",
  "",
].join("\n")
fs.writeFileSync(out, body)
console.log(`Emoji ${version}: ${groups.map((item) => `${item.id} ${item.rows.length}`).join(", ")} -> ${out}`)
