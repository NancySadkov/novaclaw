export * as SelfTool from "./self"

import { Effect, Layer, Schema } from "effect"
import { AgentV2 } from "../agent"
import { Avatar } from "../agent/avatar"
import { PermissionV2 } from "../permission"
import { AgentWorkspace } from "../agent/workspace"
import { makeLocationNode } from "../effect/app-node"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "self"

export const description = `Look up your own configuration on this NovaClaw's roster — the model you think with, whether you keep memories, your step budget, your job title, your portrait, and whether you may hand work to colleagues. Call this when a question is about YOU rather than about the work: why you did or did not remember something, whether you can take on a longer task, what you look like, or what you are set up to do. Your name and working folder are already in your prompt and are not repeated here.`

export const Input = Schema.Struct({})

const PortraitImage = Schema.Struct({
  mime: Schema.String,
  data: Schema.String,
  hash: Schema.String,
})

const ModelOutput = Schema.Struct({
  title: Schema.optional(Schema.String),
  portrait: Schema.optional(PortraitImage),
  portraitGlyph: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  pinnedModel: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Number),
  canAddressColleagues: Schema.Boolean,
  workingInOwnScratch: Schema.Boolean,
})

export const Output = Schema.Struct({
  title: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  pinnedModel: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Number),
  canAddressColleagues: Schema.Boolean,
  workingInOwnScratch: Schema.Boolean,
})
export type Output = typeof Output.Type
type ModelOutput = typeof ModelOutput.Type

export const toModelOutput = (output: Output): string => {
  const lines: string[] = []
  if (output.title) lines.push(`Your job here: ${output.title}.`)
  const modelPortrait = output as Output & { readonly portraitGlyph?: string; readonly portrait?: unknown }
  if (modelPortrait.portraitGlyph) lines.push(`Your portrait is the glyph ${modelPortrait.portraitGlyph}.`)
  else if (modelPortrait.portrait) lines.push("Your instance-owned portrait is attached below.")
  if (output.model) {
    if (output.pinnedModel === output.model)
      lines.push(`You currently think with ${output.model}; your roster pins this model to you.`)
    else if (output.pinnedModel)
      lines.push(
        `You currently think with ${output.model}. Your roster pins ${output.pinnedModel}, so this turn resolved to a different model.`,
      )
    else
      lines.push(
        `You currently think with ${output.model}. Your roster has no model pin; this is the instance's current default model as resolved for this turn.`,
      )
  } else lines.push(`NovaClaw could not identify the model running this turn.`)
  if (output.steps !== undefined) lines.push(`You may take up to ${output.steps} steps in one turn.`)
  lines.push(
    output.canAddressColleagues
      ? `You may hand work to colleagues with the \`colleague\` tool.`
      : `You cannot address other colleagues; work that is not yours goes back to the user.`,
  )
  if (output.workingInOwnScratch)
    lines.push(`You are working in your own scratch folder — the user has not pointed you at a project.`)
  return lines.join("\n")
}

export const toModelContent = (output: ModelOutput) => [
  {
    type: "text" as const,
    text: toModelOutput(output),
  },
  ...(output.portrait === undefined
    ? []
    : [{ type: "file" as const, data: output.portrait.data, mime: output.portrait.mime, name: "your-portrait" }]),
]

export const addressableByMe = (input: {
  readonly own: { readonly paused?: boolean | undefined }
  readonly selfID: string
  readonly roster: ReadonlyArray<{ readonly id: string; readonly mode?: string | undefined; readonly hidden?: boolean }>
  readonly verdict: (colleague: string) => Effect.Effect<boolean>
}): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (input.own.paused === true) return false
    for (const peer of input.roster) {
      if (String(peer.id) === input.selfID || !AgentV2.isColleague(peer)) continue
      if (yield* input.verdict(String(peer.id))) return true
    }
    return false
  })

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const agents = yield* AgentV2.Service
    const permission = yield* PermissionV2.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description,
          input: Input,
          output: ModelOutput,
          structured: Output,
          toStructuredOutput: ({ output }) => {
            const { portrait: _portrait, portraitGlyph: _portraitGlyph, ...structured } = output
            return structured
          },
          toModelOutput: ({ output }) => toModelContent(output),
          execute: (_input, context) =>
            Effect.gen(function* () {
              const id = String(context.agent ?? "")
              const modelRef = context.model ? `${context.model.providerID}/${context.model.id}` : undefined
              const model = context.model
                ? context.model.name && context.model.name !== context.model.id
                  ? `${context.model.name} (${modelRef})`
                  : modelRef
                : undefined
              const own = id === "" ? undefined : yield* agents.get(AgentV2.ID.make(id))
              const roster = yield* agents.all()
              if (own === undefined)
                return {
                  ...(model === undefined ? {} : { model }),
                  canAddressColleagues: false,
                  workingInOwnScratch: false,
                } satisfies Output
              const record = own as unknown as Record<string, unknown>
              const pinnedModelRef = own.model ? `${own.model.providerID}/${own.model.id}` : undefined
              const pinnedModel = pinnedModelRef === modelRef ? model : pinnedModelRef
              const text = (key: string) => (typeof record[key] === "string" ? (record[key] as string) : undefined)
              const portrait = yield* Effect.promise(() => Avatar.portrait(id, text("avatar"), text("name")))
              return {
                ...(text("title") === undefined ? {} : { title: text("title")! }),
                ...(model === undefined ? {} : { model }),
                ...(pinnedModel === undefined ? {} : { pinnedModel }),
                ...(typeof record["steps"] === "number" ? { steps: record["steps"] } : {}),
                ...(portrait.kind === "glyph"
                  ? { portraitGlyph: portrait.text }
                  : portrait.kind === "placeholder"
                    ? {
                        portraitGlyph: `server-owned placeholder portrait marked ${Avatar.placeholderLabel(id, text("name"))}`,
                      }
                    : {
                        portrait: {
                          mime: portrait.mime,
                          data: Buffer.from(portrait.bytes).toString("base64"),
                          hash: portrait.hash,
                        },
                      }),
                canAddressColleagues: yield* addressableByMe({
                  own,
                  selfID: id,
                  roster,
                  verdict: (colleague) =>
                    permission
                      .ask({
                        action: "colleague",
                        resources: [colleague],
                        save: ["*"],
                        sessionID: context.sessionID,
                        agent: context.agent,
                        source: {
                          type: "tool" as const,
                          messageID: context.assistantMessageID,
                          callID: context.toolCallID,
                        },
                      })
                      .pipe(
                        Effect.map((result) => result.effect === "allow"),
                        Effect.catchDefect(() => Effect.succeed(false)),
                        Effect.orElseSucceed(() => false),
                      ),
                }),
                workingInOwnScratch: AgentWorkspace.isOwnScratch({ agentID: id, directory: text("directory") }),
              } satisfies Output
            }),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/self",
  layer,
  deps: [ToolRegistry.node, AgentV2.node, PermissionV2.node],
})
