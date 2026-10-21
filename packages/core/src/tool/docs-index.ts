export * as DocsIndex from "./docs-index"

import GETTING_STARTED from "./docs/getting-started.txt"
import INSTANCES from "./docs/instances.txt"
import MODELS from "./docs/models.txt"
import PERMISSIONS from "./docs/permissions.txt"
import PRIVACY from "./docs/privacy.txt"
import RECIPES from "./docs/recipes.txt"
import SESSIONS from "./docs/sessions.txt"
import SETTINGS from "./docs/settings.txt"
import TOOLS from "./docs/tools.txt"
import TROUBLESHOOTING from "./docs/troubleshooting.txt"

const PAGES: Readonly<Record<string, string>> = {
  "getting-started": GETTING_STARTED,
  models: MODELS,
  sessions: SESSIONS,
  permissions: PERMISSIONS,
  tools: TOOLS,
  recipes: RECIPES,
  settings: SETTINGS,
  instances: INSTANCES,
  privacy: PRIVACY,
  troubleshooting: TROUBLESHOOTING,
}

export const PAGE_DIRECTORY = "docs"
export const PAGE_EXTENSION = ".txt"

export interface Section {
  readonly heading: string
  readonly text: string
}

export interface Page {
  readonly topic: string
  readonly title: string
  readonly description: string
  readonly text: string
  readonly sections: ReadonlyArray<Section>
}

export class MalformedPage extends Error {
  constructor(topic: string, reason: string) {
    super(`docs page "${topic}" is malformed: ${reason}`)
    this.name = "MalformedPage"
  }
}

const TITLE_LINE = /^# (\S.*)$/

export const parse = (topic: string, text: string): Page => {
  const lines = text.split("\n")
  const titleMatch = TITLE_LINE.exec(lines[0] ?? "")
  if (!titleMatch) throw new MalformedPage(topic, "line 1 must be `# <title>`")
  const description = lines[1] ?? ""
  if (description.trim() === "") throw new MalformedPage(topic, "line 2 must be the one-line description")
  if (description.startsWith("#")) throw new MalformedPage(topic, "line 2 is a heading, not a description")
  if (description.trim() !== description) throw new MalformedPage(topic, "line 2 has leading/trailing whitespace")
  if ((lines[2] ?? "").trim() !== "") throw new MalformedPage(topic, "line 3 must be blank")

  const sections: Section[] = []
  let current: { heading: string; body: string[] } | undefined
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (current) sections.push({ heading: current.heading, text: current.body.join("\n").trimEnd() })
      current = { heading: line.slice(3).trim(), body: [line] }
      continue
    }
    current?.body.push(line)
  }
  if (current) sections.push({ heading: current.heading, text: current.body.join("\n").trimEnd() })

  return { topic, title: titleMatch[1]!.trim(), description, text, sections }
}

export const build = (pages: Readonly<Record<string, string>>): ReadonlyArray<Page> =>
  Object.entries(pages)
    .map(([topic, text]) => parse(topic, text))
    .sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0))

export const pages: ReadonlyArray<Page> = build(PAGES)

export const topics: ReadonlyArray<string> = pages.map((page) => page.topic)

export const find = (topic: string): Page | undefined => {
  const wanted = topic.trim().toLowerCase()
  return pages.find((page) => page.topic === wanted)
}

export const promptLines = (): ReadonlyArray<string> => pages.map((page) => `${page.topic} — ${page.description}`)

const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim()

export const sectionLines = (page: Page): ReadonlyArray<string> => page.sections.map((section) => section.heading)

export interface Hit {
  readonly topic: string
  readonly heading: string | undefined
  readonly line: string
}

export const SNIPPET_LIMIT = 240

const snippets = (page: Page): ReadonlyArray<{ heading: string | undefined; text: string }> => {
  const out: Array<{ heading: string | undefined; text: string }> = []
  let heading: string | undefined
  let current: string[] = []
  const flush = () => {
    if (current.length > 0) out.push({ heading, text: oneLine(current.join(" ")) })
    current = []
  }
  for (const line of page.text.split("\n")) {
    if (line.startsWith("## ")) {
      flush()
      heading = line.slice(3).trim()
      continue
    }
    if (line.startsWith("# ")) continue
    if (line.trim() === "") {
      flush()
      continue
    }
    if (/^\s*(?:[-*]|\d+\.)\s/.test(line)) flush()
    current.push(line.trim())
  }
  flush()
  return out
}

export const search = (query: string, limit: number): ReadonlyArray<Hit> => {
  const needle = oneLine(query).toLowerCase()
  if (needle === "") return []
  const hits: Hit[] = []
  for (const page of pages) {
    for (const snippet of snippets(page)) {
      if (!snippet.text.toLowerCase().includes(needle)) continue
      if (hits.length >= limit) return hits
      const line =
        snippet.text.length <= SNIPPET_LIMIT ? snippet.text : `${snippet.text.slice(0, SNIPPET_LIMIT).trimEnd()}…`
      hits.push({ topic: page.topic, heading: snippet.heading, line })
    }
  }
  return hits
}
