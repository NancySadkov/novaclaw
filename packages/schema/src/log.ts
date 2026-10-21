import { Cause, Effect } from "effect"
import { ATTRIBUTE_CLASSES, type Attributes, encodeList, type EventKey, EVENTS } from "./log-events"

const LOG_AT = {
  debug: Effect.logDebug,
  info: Effect.logInfo,
  warn: Effect.logWarning,
  error: Effect.logError,
} as const

export const fault = (error: unknown): string => {
  if (Cause.isCause(error)) return Cause.pretty(error)

  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`

  if (typeof error === "object" && error !== null) {
    try {
      const json = JSON.stringify(error, null, 2)
      if (json === "{}") {
        const rendered = String(error)
        if (rendered && rendered !== "[object Object]") return rendered
        const ctor = error.constructor?.name
        const prefix = ctor && ctor !== "Object" ? ctor : "Error"
        const names = Object.getOwnPropertyNames(error)
        return names.length === 0 ? `${prefix} (no message)` : `${prefix} { ${names.join(", ")} }`
      }
      return json
    } catch {
      return "Unexpected error (unserializable)"
    }
  }

  return String(error)
}

const encode = (key: EventKey, name: string, value: unknown): unknown => {
  const cls = (EVENTS[key].attributes as Readonly<Record<string, keyof typeof ATTRIBUTE_CLASSES>>)[name]
  return cls === "list" ? encodeList(value as ReadonlyArray<string>) : value
}

export const event = <K extends EventKey>(key: K, attributes: Attributes<K>): Effect.Effect<void> => {
  const declaration = EVENTS[key]
  const encoded: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(attributes as Readonly<Record<string, unknown>>))
    encoded[name] = encode(key, name, value)
  return LOG_AT[declaration.level]({ event: key }, declaration.message, encoded)
}

export * as Log from "./log"
