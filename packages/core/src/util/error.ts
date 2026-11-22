import { Schema } from "effect"

export abstract class NamedError extends Error {
  abstract schema(): Schema.Top
  abstract toObject(): { name: string; data: unknown }

  static hasName(error: unknown, name: string): boolean {
    return (
      typeof error === "object" && error !== null && "name" in error && (error as Record<string, unknown>).name === name
    )
  }

  static create<Name extends string, Fields extends Schema.Struct.Fields>(
    name: Name,
    fields: Fields,
  ): ReturnType<typeof NamedError.createSchemaClass<Name, Schema.Struct<Fields>>>
  static create<Name extends string, DataSchema extends Schema.Top>(
    name: Name,
    data: DataSchema,
  ): ReturnType<typeof NamedError.createSchemaClass<Name, DataSchema>>
  static create<Name extends string>(name: Name, data: Schema.Top | Schema.Struct.Fields) {
    return NamedError.createSchemaClass(name, Schema.isSchema(data) ? data : Schema.Struct(data))
  }

  static createSchemaClass<Name extends string, DataSchema extends Schema.Top>(name: Name, data: DataSchema) {
    const schema = Schema.Struct({
      name: Schema.Literal(name),
      data,
    }).annotate({ identifier: name })
    type Data = Schema.Schema.Type<DataSchema>

    const result = class extends NamedError {
      public static readonly Schema = schema
      public static readonly EffectSchema = schema
      public static readonly tag = name

      public override readonly name = name

      constructor(
        public readonly data: Data,
        options?: ErrorOptions,
      ) {
        super(name, options)
        this.name = name
      }

      static isInstance(input: unknown): input is InstanceType<typeof result> {
        return NamedError.hasName(input, name)
      }

      schema() {
        return schema
      }

      toObject() {
        return {
          name: name,
          data: this.data,
        }
      }
    }
    Object.defineProperty(result, "name", { value: name })
    return result
  }

  public static readonly Unknown = NamedError.create("UnknownError", {
    message: Schema.String,
    ref: Schema.optional(Schema.String),
  })

  public static internalMessage(ref?: string, detail?: string) {
    const reason = detail?.trim()
      ? detail.trim()
      : "NovaClaw could not complete this request because of an unexpected problem."
    const reference = ref ? ` Diagnostic reference: ${ref}.` : ""
    return `${reason} Nothing has been lost.${reference} Please try again; if it keeps happening, share this message.`
  }
}

const CAUSE_CHAIN_LIMIT = 6
const CAUSE_SEPARATOR = " — caused by: "

export function errorChain(error: unknown): string {
  const messages: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < CAUSE_CHAIN_LIMIT; depth++) {
    if (current === null || current === undefined || current === "") break
    const message = chainMessage(current)
    if (message !== "" && !messages.includes(message)) messages.push(message)
    if (typeof current !== "object") break
    const cause = (current as { cause?: unknown }).cause
    if (cause === undefined || cause === current) break
    current = cause
  }
  return messages.join(CAUSE_SEPARATOR)
}

const chainMessage = (value: unknown): string => {
  if (value instanceof Error) return value.message
  if (typeof value === "string") return value
  if (typeof value === "object" && value !== null) {
    const message = (value as { message?: unknown }).message
    if (typeof message === "string") return message
  }
  const text = String(value)
  return text === "[object Object]" ? "" : text
}
