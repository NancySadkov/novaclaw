export * as MessengerCommands from "./commands"


export type Command =
  | { readonly kind: "pair"; readonly code: string }
  | { readonly kind: "new"; readonly agent?: string }
  | { readonly kind: "sessions" }
  | { readonly kind: "use"; readonly index: number }
  | { readonly kind: "stop" }
  | { readonly kind: "status" }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly name: string }

export function parse(text: string): Command | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith("/")) return undefined
  const [head = "", ...rest] = trimmed.slice(1).split(/\s+/)
  const name = (head.split("@")[0] ?? "").toLowerCase()
  if (name.length === 0 || !/^[a-z][a-z0-9_]*$/.test(name)) return undefined
  switch (name) {
    case "pair":
      return { kind: "pair", code: rest.join(" ").trim() }
    case "new":
      return rest[0] === undefined ? { kind: "new" } : { kind: "new", agent: rest[0] }
    case "sessions":
      return { kind: "sessions" }
    case "use": {
      const index = Number.parseInt(rest[0] ?? "", 10)
      return Number.isInteger(index) && index >= 1 ? { kind: "use", index } : { kind: "unknown", name }
    }
    case "stop":
      return { kind: "stop" }
    case "status":
      return { kind: "status" }
    case "help":
    case "start":
      return { kind: "help" }
    default:
      return { kind: "unknown", name }
  }
}
