export * as DocsTool from "./docs"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { DocsIndex } from "./docs-index"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "docs"

const ListOp = Schema.Struct({
  op: Schema.Literal("list"),
  topic: Schema.optional(Schema.String).annotate({
    description: "Lists page's sections",
  }),
})

const ReadOp = Schema.Struct({
  op: Schema.Literal("read"),
  topic: Schema.String.annotate({ description: "Topic from description" }),
  section: Schema.optional(Schema.String).annotate({
    description: "Heading from list",
  }),
})

const SearchOp = Schema.Struct({
  op: Schema.Literal("search"),
  query: Schema.String.annotate({ description: "Words; returns matching lines" }),
  k: Schema.optional(Schema.Finite).annotate({ description: "Default 10" }),
})

export const Input = Schema.Union([ListOp, ReadOp, SearchOp])

export const Output = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
})
export type Output = typeof Output.Type

export const DEFAULT_SEARCH_LIMIT = 10
const MAX_SEARCH_LIMIT = 30

export const description = [
  "NovaClaw manual, same as #<OPERATOR_NAME>'s. Consult instead of guessing how NovaClaw works. Topics:",
  ...DocsIndex.promptLines(),
].join("\n")

const renderTopics = () =>
  ["NovaClaw manual — topics (read one with {op:'read',topic:'<name>'}):", ...DocsIndex.promptLines()].join("\n")

const unknownTopic = (topic: string) =>
  new ToolFailure({
    message: `No manual topic named "${topic}". Topics: ${DocsIndex.topics.join(", ")}`,
  })

export const run = (input: typeof Input.Type): Output | ToolFailure => {
  switch (input.op) {
    case "list": {
      if (input.topic === undefined || input.topic.trim() === "") return { ok: true, message: renderTopics() }
      const page = DocsIndex.find(input.topic)
      if (!page) return unknownTopic(input.topic)
      const headings = DocsIndex.sectionLines(page)
      return {
        ok: true,
        message: [
          `${page.topic} — ${page.description}`,
          ...(headings.length === 0
            ? ["(no sections — read the whole page)"]
            : ["Sections (read one with {op:'read',topic,section}):", ...headings.map((heading) => `- ${heading}`)]),
        ].join("\n"),
      }
    }
    case "read": {
      const page = DocsIndex.find(input.topic)
      if (!page) return unknownTopic(input.topic)
      if (input.section === undefined || input.section.trim() === "") return { ok: true, message: page.text.trimEnd() }
      const wanted = input.section.trim().toLowerCase()
      const section = page.sections.find((candidate) => candidate.heading.toLowerCase() === wanted)
      if (!section) {
        const headings = DocsIndex.sectionLines(page)
        return {
          ok: false,
          message: [
            `"${input.section}" is not a section of ${page.topic}.`,
            ...(headings.length === 0 ? [] : [`Sections: ${headings.join(" · ")}`]),
            `Read the whole page with {op:'read',topic:'${page.topic}'}.`,
          ].join("\n"),
        }
      }
      return { ok: true, message: `# ${page.title} → ${section.heading}\n\n${section.text}` }
    }
    case "search": {
      const requested = input.k === undefined ? DEFAULT_SEARCH_LIMIT : Math.floor(input.k)
      const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Number.isFinite(requested) ? requested : DEFAULT_SEARCH_LIMIT))
      const hits = DocsIndex.search(input.query, limit)
      if (hits.length === 0) {
        return {
          ok: false,
          message: [
            `Nothing in the manual matches "${input.query}".`,
            `Topics: ${DocsIndex.topics.join(", ")} — read one with {op:'read',topic:'<name>'}.`,
          ].join("\n"),
        }
      }
      return {
        ok: true,
        message: hits
          .map((hit) => `${hit.topic}${hit.heading === undefined ? "" : ` › ${hit.heading}`} · ${hit.line}`)
          .join("\n"),
      }
    }
  }
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    yield* tools
      .register({
        [name]: Tool.make({
          description,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
          execute: (input) => {
            const result = run(input)
            return result instanceof ToolFailure ? Effect.fail(result) : Effect.succeed(result)
          },
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({ name: "tool/docs", layer, deps: [ToolRegistry.node] })
