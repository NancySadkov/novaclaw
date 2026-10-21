import { Effect, Schema } from "effect"
import * as ProviderShared from "../protocols/shared"
import type { LLMError, LLMEvent, LLMRequest, ProtocolID } from "../schema"

export interface Protocol<Body, Frame, Event, State> {
  readonly id: ProtocolID
  readonly body: ProtocolBody<Body>
  readonly stream: ProtocolStream<Frame, Event, State>
}

export interface ProtocolBody<Body> {
  readonly schema: Schema.Codec<Body, unknown>
  readonly from: (request: LLMRequest) => Effect.Effect<Body, LLMError>
  readonly conversation: ConversationField<Body>
}

export interface ConversationField<Body> {
  readonly name: string
  readonly read: (body: Body) => ReadonlyArray<unknown>
}

export interface ProtocolStream<Frame, Event, State> {
  readonly event: Schema.Codec<Event, Frame>
  readonly initial: (request: LLMRequest) => State
  readonly step: (state: State, event: Event) => Effect.Effect<readonly [State, ReadonlyArray<LLMEvent>], LLMError>
  readonly terminal?: (event: Event) => boolean
  readonly onHalt: (state: State) => ReadonlyArray<LLMEvent>
}

const guardConversation = <Body>(id: ProtocolID, body: ProtocolBody<Body>): ProtocolBody<Body>["from"] =>
  Effect.fn(`${id}.body.from`)(function* (request: LLMRequest) {
    const built = yield* body.from(request)
    if (body.conversation.read(built).length > 0) return built
    return yield* ProviderShared.invalidRequest(
      `${id} has nothing to send: \`${body.conversation.name}\` is empty after lowering ` +
        `${request.messages.length} message(s) and ${request.system.length} system part(s)`,
    )
  })

export const make = <Body, Frame, Event, State>(
  input: Protocol<Body, Frame, Event, State>,
): Protocol<Body, Frame, Event, State> => ({
  ...input,
  body: { ...input.body, from: guardConversation(input.id, input.body) },
})

export const jsonEvent = <const S extends Schema.Top>(schema: S) => Schema.fromJsonString(schema)

export * as Protocol from "./protocol"
