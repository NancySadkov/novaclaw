export * as ToolSearchTool from "./tool-search"

import { Lenient } from "./lenient"
import { Effect, Layer, Option, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { AgentV2 } from "../agent"
import { Location } from "../location"
import { Operator } from "../operator"
import { Template } from "../template"
import { SessionOrigin } from "../session/origin"
import { ToolCatalogue } from "../tool-catalogue"
import { ToolCatalogueStore } from "../tool-catalogue-store"
import { RESULT_KIND } from "../tool-discovery"
import { ToolOutputStore } from "../tool-output-store"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const DESCRIPTION =
  "Find installed tools beyond those listed; returns callable schemas. Use when asked what you can do"

export const name = "tool_search"

export const DEFAULT_LIMIT = 5
export const MAX_LIMIT = 20

export const Input = Schema.Struct({
  query: Schema.String.annotate({
    description: "Capability in plain words",
  }),
  limit: Schema.optional(Schema.Number).annotate({
    description: `Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}`,
  }),
})

const Category = Schema.Struct({ server: Schema.String, categories: Schema.Array(Schema.String) })
const DiscoveredTool = Schema.Struct({
  name: Schema.String,
  server: Schema.String,
  description: Schema.String,
  input_schema: Schema.Unknown,
  arguments: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.optional(Schema.String) })),
})
export const Output = Schema.Struct({
  kind: Schema.Literals([RESULT_KIND, "tool-search-empty", "tool-search-unavailable"]),
  query: Schema.String,
  message: Schema.String,
  tools: Schema.Array(DiscoveredTool),
  categories: Schema.Array(Category),
})
export type Output = typeof Output.Type

export const render = (output: Output) => {
  const { message, ...metadata } = output
  return `${message}\n\n${SessionOrigin.externalContentFrame("installed tool catalogue metadata")}${JSON.stringify(metadata, null, 2)}`
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const registry = yield* ToolRegistry.Service
    const store = yield* ToolCatalogueStore.Service
    const outputStore = yield* ToolOutputStore.Service
    const location = yield* Location.Service
    const agents = Option.getOrUndefined(yield* Effect.serviceOption(AgentV2.Service))
    yield* tools
      .register({
        [name]: Tool.make({
          description:
            DESCRIPTION,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: render(output) }],
          execute: (input, context) => {
            const deferred = context.deferredTools ?? []
            const allowed = new Set(deferred.map((source) => source.definition.name))
            return Effect.gen(function* () {
              const limits = yield* outputStore.limits()
              const operatorName = Operator.nameIn(agents === undefined ? [] : yield* agents.all())
              const found = yield* Effect.gen(function* () {
                const catalogue = yield* registry.catalogue()
                yield* store.replace(location.directory, ToolCatalogue.rows(location.directory, catalogue))
                return yield* store.search(location.directory, input.query, Lenient.clampInt(input.limit, 1, MAX_LIMIT, DEFAULT_LIMIT), allowed)
              }).pipe(
                Effect.map((hits): Output => resultWithin(limits, input.query, deferred, hits)),
                Effect.catch((error) => {
                  const message = `tool_search is unavailable because its catalogue index failed: ${error instanceof Error ? error.message : String(error)}. Resident tools remain callable.`
                  return Effect.succeed({
                    kind: "tool-search-unavailable" as const,
                    query: input.query,
                    message,
                    tools: [],
                    categories: boundedCategories(input.query, deferred, limits, "tool-search-unavailable", message),
                  })
                }),
              )
              return Template.fillDeep(found, { OPERATOR_NAME: operatorName })
            })
          },
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/tool-search",
  layer,
  deps: [ToolRegistry.node, ToolCatalogueStore.node, ToolOutputStore.node, Location.node, AgentV2.node],
})

function resultWithin(
  limits: { readonly maxBytes: number; readonly maxLines: number },
  query: string,
  deferred: ReadonlyArray<ToolCatalogue.Source>,
  hits: ReadonlyArray<ToolCatalogueStore.SearchHit>,
): Output {
  const candidates = hits.map((hit) => ({
    name: hit.name,
    server: hit.server,
    description: hit.description,
    input_schema: hit.inputSchema,
    arguments: hit.arguments,
  }))
  for (let count = candidates.length; count > 0; count--) {
    const output = discoveryOutput(
      query,
      candidates.slice(0, count),
      candidates.slice(count).map((candidate) => candidate.name),
    )
    if (fits(render(output), limits)) return output
  }
  const kind = hits.length === 0 ? "tool-search-empty" : "tool-search-unavailable"
  const build = (message: string): Output => ({
    kind,
    query,
    message,
    tools: [],
    categories: boundedCategories(query, deferred, limits, kind, message),
  })
  if (hits.length === 0)
    return build(
      "tool_search found no matching deferred tool. Try a category or capability named below; an empty result is not a callable schema.",
    )
  const named = build(
    `tool_search matched ${nameList(candidates.map((candidate) => candidate.name))}, but ${candidates.length === 1 ? "its complete schema exceeds" : "even the top-ranked one alone exceeds"} the configured tool-output limit. Narrow the query or raise that limit in Developer settings; no partial schema was disclosed.`,
  )
  if (fits(render(named), limits)) return named
  return build(
    "tool_search found a match, but its complete schema exceeds the configured tool-output limit. Narrow the query or raise that limit in Developer settings; no partial schema was disclosed.",
  )
}

const WITHHELD_NAME_BUDGET = 240

function nameList(names: ReadonlyArray<string>): string {
  const shown: Array<string> = []
  let budget = WITHHELD_NAME_BUDGET
  for (const name of names) {
    budget -= name.length + 2
    if (budget < 0 && shown.length > 0) break
    shown.push(name)
  }
  return shown.length === names.length
    ? shown.join(", ")
    : `${shown.join(", ")} and ${names.length - shown.length} more`
}

function discoveryOutput(query: string, tools: Output["tools"], omitted: ReadonlyArray<string>): Output {
  const partial =
    omitted.length === 0
      ? ""
      : ` This answer is PARTIAL: ${nameList(omitted)} also matched, ranked below the schemas above, and ${omitted.length === 1 ? "was" : "were"} withheld because the complete result would exceed the configured tool-output limit. ${omitted.length === 1 ? "It is" : "They are"} NOT callable and no partial schema was disclosed — narrow the query, lower \`limit\`, or raise the tool-output limit in Developer settings.`
  return {
    kind: RESULT_KIND,
    query,
    message:
      `These ${tools.length} complete schema${tools.length === 1 ? " is" : "s are"} now callable for this session. ` +
      "Invoke one with the resident tool_call tool: pass its exact name as `name` and an object satisfying its input_schema as `input`." +
      partial,
    tools,
    categories: [],
  }
}

function boundedCategories(
  query: string,
  deferred: ReadonlyArray<ToolCatalogue.Source>,
  limits: { readonly maxBytes: number; readonly maxLines: number },
  kind: "tool-search-empty" | "tool-search-unavailable",
  message: string,
): Output["categories"] {
  const categories: Array<Output["categories"][number]> = []
  for (const category of ToolCatalogue.manifest(deferred)) {
    const candidate: Output = {
      kind,
      query,
      message,
      tools: [],
      categories: [...categories, category],
    }
    if (!fits(render(candidate), limits)) break
    categories.push(category)
  }
  return categories
}

function fits(value: string, limits: { readonly maxBytes: number; readonly maxLines: number }) {
  return Buffer.byteLength(value, "utf-8") <= limits.maxBytes && value.split("\n").length <= limits.maxLines
}
