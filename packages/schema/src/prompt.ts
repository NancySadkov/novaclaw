import { Schema } from "effect"
import { optional } from "./schema"
import { statics } from "./schema"

export interface Source extends Schema.Schema.Type<typeof Source> {}
export const Source = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
  text: Schema.String,
}).annotate({ identifier: "Prompt.Source" })

export interface FileAttachment extends Schema.Schema.Type<typeof FileAttachment> {}
export const FileAttachment = Schema.Struct({
  uri: Schema.String,
  sourceUri: Schema.String.pipe(optional),
  mime: Schema.String,
  name: Schema.String.pipe(optional),
  description: Schema.String.pipe(optional),
  source: Source.pipe(optional),
})
  .annotate({ identifier: "Prompt.FileAttachment" })
  .pipe(
    statics((schema) => ({
      create: (input: FileAttachment) =>
        schema.make({
          uri: input.uri,
          sourceUri: input.sourceUri,
          mime: input.mime,
          name: input.name,
          description: input.description,
          source: input.source,
        }),
    })),
  )

export interface AgentAttachment extends Schema.Schema.Type<typeof AgentAttachment> {}
export const AgentAttachment = Schema.Struct({
  name: Schema.String,
  source: Source.pipe(optional),
}).annotate({ identifier: "Prompt.AgentAttachment" })

export const Origin = Schema.Union([
  Schema.Struct({
    via: Schema.Literal("agent"),
    sessionID: Schema.String,
    label: Schema.String.pipe(optional),
    relation: Schema.Literals(["parent", "peer"]).pipe(optional),
    turn: Schema.Literals(["ask", "answer", "announce"]).pipe(optional),
    hops: Schema.Finite.pipe(optional),
    path: Schema.Array(Schema.String).pipe(optional),
    conversation: Schema.String.pipe(optional),
    participants: Schema.Array(Schema.String).pipe(optional),
    names: Schema.Record(Schema.String, Schema.String).pipe(optional),
    announce: Schema.Boolean.pipe(optional),
  }),
  Schema.Struct({
    via: Schema.Literal("messenger"),
    driver: Schema.String,
    accountID: Schema.String,
    chatID: Schema.String,
    chatKind: Schema.String.pipe(optional),
    chatTitle: Schema.String.pipe(optional),
    senderID: Schema.String,
    senderName: Schema.String,
    messageID: Schema.String,
    replyTo: Schema.String.pipe(optional),
    trust: Schema.Literals(["operator", "client", "audience"]),
    at: Schema.Finite.pipe(optional),
    firstContact: Schema.Boolean.pipe(optional),
  }),
  Schema.Struct({
    via: Schema.Literal("operator"),
    sessionID: Schema.String,
    agent: Schema.String,
    name: Schema.String,
  }),
  Schema.Struct({
    via: Schema.Literal("swarm"),
    from: Schema.String,
    name: Schema.String.pipe(optional),
  }),
]).annotate({ identifier: "Prompt.Origin" })
export type Origin = typeof Origin.Type

export interface Prompt extends Schema.Schema.Type<typeof Prompt> {}
export const Prompt = Schema.Struct({
  text: Schema.String,
  files: Schema.Array(FileAttachment).pipe(optional),
  agents: Schema.Array(AgentAttachment).pipe(optional),
  origin: Origin.pipe(optional),
})
  .annotate({ identifier: "Prompt" })
  .pipe(
    statics((schema) => ({
      equivalence: Schema.toEquivalence(schema),
      fromUserMessage: (input: Pick<Prompt, "text" | "files" | "agents" | "origin">) =>
        schema.make({
          text: input.text,
          ...(input.files === undefined ? {} : { files: input.files }),
          ...(input.agents === undefined ? {} : { agents: input.agents }),
          ...(input.origin === undefined ? {} : { origin: input.origin }),
        }),
    })),
  )
