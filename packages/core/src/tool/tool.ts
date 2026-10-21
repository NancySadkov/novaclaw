export * as Tool from "./tool"

import {
  ToolDefinition,
  ToolFailure,
  ToolOutput,
  truncatedArgsMessage,
  truncatedArgsResult,
  type ToolCall,
} from "@novaclaw/llm"
import { Effect, JsonSchema, Schema } from "effect"
import type { AgentV2 } from "../agent"
import { PermissionV2 } from "../permission"
import type { SessionMessage } from "../session/message"
import type { SessionSchema } from "../session/schema"
import type { ToolCatalogue } from "../tool-catalogue"
import type { ToolTruncation } from "./truncation"

export interface Context {
  readonly sessionID: SessionSchema.ID
  readonly agent: AgentV2.ID
  readonly assistantMessageID: SessionMessage.ID
  readonly toolCallID: string
  readonly deadline?: {
    readonly startedAt: number
    readonly expiresAt: number
    readonly timeoutMs: number
    readonly limitMs: number
  }
  readonly commandLaunch?: { readonly succeeded: () => void }
  readonly model?: {
    readonly providerID: string
    readonly id: string
    readonly name?: string
  }
  readonly timing?: {
    readonly begin: (phase: SessionMessage.TurnPhase) => Effect.Effect<() => Effect.Effect<void>>
  }
  readonly attachmentPaths?: ReadonlySet<string>
  readonly deferredTools?: ReadonlyArray<ToolCatalogue.Source>
  readonly invokeDeferred?: (name: string, input: Record<string, unknown>) => Effect.Effect<ToolOutput, ToolFailure>
  readonly imageBudget?: {
    readonly limit: number
    readonly held: number
  }
}

export type SchemaType<A> = Schema.Codec<A, any, never, never>

declare const TypeId: unique symbol

export interface Definition<Input extends SchemaType<any>, Output extends SchemaType<any>> {
  readonly [TypeId]: {
    readonly _Input: Input
    readonly _Output: Output
  }
}

export type AnyTool = Definition<any, any>
export type SideEffectClass = "read" | "idempotent-write" | "non-idempotent" | "external-unknown"
export const Failure = ToolFailure
export type Failure = ToolFailure

export class RegistrationError extends Schema.TaggedErrorClass<RegistrationError>()("Tool.RegistrationError", {
  name: Schema.String,
  message: Schema.String,
}) {}

export type Content =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "file"; readonly data: string; readonly mime: string; readonly name?: string }

type Config<
  Input extends SchemaType<any>,
  Output extends SchemaType<any>,
  Structured extends SchemaType<any> = Output,
> = {
  readonly sideEffect?: SideEffectClass
  readonly description: string
  readonly input: Input
  readonly variants?: Readonly<Record<string, Schema.Top>>
  readonly output: Output
  readonly outputPreview?: ToolTruncation.PreviewPolicy
  readonly structured?: Structured
  readonly toStructuredOutput?: (input: {
    readonly input: Schema.Schema.Type<Input>
    readonly output: Output["Encoded"]
  }) => Schema.Schema.Type<Structured>
  readonly execute: (
    input: Schema.Schema.Type<Input>,
    context: Context,
  ) => Effect.Effect<Schema.Schema.Type<Output>, ToolFailure>
  readonly toModelOutput?: (input: {
    readonly input: Schema.Schema.Type<Input>
    readonly output: Output["Encoded"]
  }) => ReadonlyArray<Content>
}

type Runtime = {
  readonly sideEffect: SideEffectClass
  readonly permission?: string
  readonly deferred?: boolean
  readonly outputPreview?: ToolTruncation.PreviewPolicy
  readonly definition: (name: string, variant?: string | undefined) => ToolDefinition
  readonly settle: (call: ToolCall, context: Context) => Effect.Effect<ToolOutput, ToolFailure>
}

export function lazy(config: {
  readonly definition: ToolDefinition
  readonly sideEffect: SideEffectClass
  readonly load: Effect.Effect<AnyTool, ToolFailure>
}): AnyTool {
  const tool = Object.freeze({}) as AnyTool
  runtimes.set(tool, {
    deferred: true,
    sideEffect: config.sideEffect,
    definition: (name) => new ToolDefinition({ ...config.definition, name }),
    settle: (call, context) =>
      config.load.pipe(Effect.flatMap((implementation) => settle(implementation, call, context))),
  })
  return tool
}

const runtimes = new WeakMap<AnyTool, Runtime>()

export function make<
  Input extends SchemaType<any>,
  Output extends SchemaType<any>,
  Structured extends SchemaType<any> = Output,
>(config: Config<Input, Output, Structured>): Definition<Input, Structured> {
  const tool = Object.freeze({}) as Definition<Input, Structured>
  const definitions = new Map<string, ToolDefinition>()
  runtimes.set(tool, {
    sideEffect: config.sideEffect ?? "external-unknown",
    outputPreview: config.outputPreview,
    definition: (name, variant) => {
      const key = variant === undefined ? name : `${name}#${variant}`
      const cached = definitions.get(key)
      if (cached) return cached
      const narrowed = variant === undefined ? undefined : config.variants?.[variant]
      const definition = new ToolDefinition({
        name,
        description: config.description,
        inputSchema: toJsonSchema(narrowed ?? config.input),
        outputSchema: toJsonSchema(config.structured ?? config.output),
      })
      definitions.set(key, definition)
      return definition
    },
    settle: (call, context) =>
      Schema.decodeUnknownEffect(config.input)(call.input).pipe(
        Effect.mapError((error) => new ToolFailure({ message: `Invalid tool input: ${error.message}` })),
        Effect.flatMap((input) =>
          config.execute(input, context).pipe(
            Effect.flatMap((output) =>
              Schema.encodeEffect(config.output)(output).pipe(
                Effect.flatMap((output) => {
                  if (!config.structured || !config.toStructuredOutput)
                    return Effect.succeed({ output, structured: output })
                  return Schema.encodeEffect(config.structured)(config.toStructuredOutput({ input, output })).pipe(
                    Effect.map((structured) => ({ output, structured })),
                  )
                }),
                Effect.mapError(
                  (error) =>
                    new ToolFailure({
                      message: `Tool returned an invalid value for its output schema: ${error.message}`,
                    }),
                ),
              ),
            ),
            Effect.map(({ output, structured }) => ({
              structured,
              content:
                config.toModelOutput?.({ input, output }).map((part) =>
                  part.type === "text"
                    ? { type: "text" as const, text: part.text }
                    : {
                        type: "file" as const,
                        uri: `data:${part.mime};base64,${part.data}`,
                        mime: part.mime,
                        name: part.name,
                      },
                ) ?? (typeof output === "string" ? [{ type: "text" as const, text: output }] : []),
            })),
          ),
        ),
      ),
  })
  return tool
}

export function makeExternal(config: {
  readonly sideEffect?: SideEffectClass
  readonly description: string
  readonly inputSchema: JsonSchema.JsonSchema
  readonly outputSchema?: JsonSchema.JsonSchema
  readonly execute: (
    input: unknown,
    context: Context,
  ) => Effect.Effect<{ readonly structured: unknown; readonly content: ReadonlyArray<Content> }, ToolFailure>
}): AnyTool {
  const tool = Object.freeze({}) as AnyTool
  const definitions = new Map<string, ToolDefinition>()
  runtimes.set(tool, {
    sideEffect: config.sideEffect ?? "external-unknown",
    definition: (name) => {
      const cached = definitions.get(name)
      if (cached) return cached
      const definition = new ToolDefinition({
        name,
        description: config.description,
        inputSchema: config.inputSchema,
        outputSchema: config.outputSchema ?? { type: "object" },
      })
      definitions.set(name, definition)
      return definition
    },
    settle: (call, context) =>
      config.execute(call.input, context).pipe(
        Effect.map((result) => ({
          structured: result.structured,
          content: result.content.map((part) =>
            part.type === "text"
              ? { type: "text" as const, text: part.text }
              : {
                  type: "file" as const,
                  uri: `data:${part.mime};base64,${part.data}`,
                  mime: part.mime,
                  name: part.name,
                },
          ),
        })),
      ),
  })
  return tool
}

export const validateName = (name: string): Effect.Effect<void, RegistrationError> =>
  /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)
    ? Effect.void
    : Effect.fail(new RegistrationError({ name, message: `Invalid tool name: ${name}` }))

export const declaredPermission = (tool: AnyTool): string | undefined => runtimeOf(tool).permission

export const validateRegistration = (name: string, tool: AnyTool): Effect.Effect<void, RegistrationError> =>
  validateName(name).pipe(
    Effect.flatMap((): Effect.Effect<void, RegistrationError> => {
      if (declaredPermission(tool) !== name) return Effect.void
      return Effect.fail(
        new RegistrationError({
          name,
          message:
            `Tool "${name}" declares the permission action "${name}" — the same name it is being ` +
            `registered under. That is a no-op rather than a gate: Tool.permission already falls back ` +
            `to the registered name, so the tool answers to "${name}" either way. Drop the ` +
            `Tool.withPermission wrap, or point it at the action this tool must actually answer to.`,
        }),
      )
    }),
  )

export const withPermission = <Input extends SchemaType<any>, Output extends SchemaType<any>>(
  tool: Definition<Input, Output>,
  permission: string,
) => {
  const decorated = Object.freeze({}) as Definition<Input, Output>
  runtimes.set(decorated, { ...runtimeOf(tool), permission })
  return decorated
}

export const withDeferred = <Input extends SchemaType<any>, Output extends SchemaType<any>>(
  tool: Definition<Input, Output>,
) => {
  const decorated = Object.freeze({}) as Definition<Input, Output>
  runtimes.set(decorated, { ...runtimeOf(tool), deferred: true })
  return decorated
}

export const permission = (tool: AnyTool, name: string) => runtimeOf(tool).permission ?? name
export const isDeferred = (tool: AnyTool) => runtimeOf(tool).deferred === true
export const definition = (name: string, tool: AnyTool, variant?: string) => runtimeOf(tool).definition(name, variant)
export const sideEffect = (tool: AnyTool) => runtimeOf(tool).sideEffect
export const outputPreview = (tool: AnyTool) => runtimeOf(tool).outputPreview ?? "balanced"
export const settle = (tool: AnyTool, call: ToolCall, context: Context) => {
  const truncated = truncatedArgsMessage(call.input)
  if (truncated !== undefined)
    return Effect.fail(new ToolFailure({ message: truncatedArgsResult(call.name, truncated) }))
  return runtimeOf(tool).settle(call, context)
}

export const absorb =
  (fallback: string | ((error: unknown) => string)) =>
  (error: unknown): ToolFailure => {
    if (error instanceof ToolFailure) return error
    const denial = PermissionV2.denialMessage(error)
    if (denial) return new ToolFailure({ message: denial })
    return new ToolFailure({ message: typeof fallback === "function" ? fallback(error) : fallback, error })
  }

function runtimeOf(tool: AnyTool) {
  const runtime = runtimes.get(tool)
  if (!runtime) throw new TypeError("Invalid Core Tool value")
  return runtime
}

function toJsonSchema(schema: Schema.Top): JsonSchema.JsonSchema {
  const document = Schema.toJsonSchemaDocument(schema)
  if (Object.keys(document.definitions).length === 0) return document.schema
  return { ...document.schema, $defs: document.definitions }
}
