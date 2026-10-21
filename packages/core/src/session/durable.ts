export * as Durable from "./durable"


export const DURABLE_ITEMS_MAX = 10
export const DURABLE_NAME_MAX = 30
export const DURABLE_VALUE_MAX = 512

export const keyOf = (name: string): string => {
  const folded = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._:-]+/gu, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
  return folded.length > 0 ? folded.slice(0, 128) : `item-${digestOf(name)}`
}

export const digestOf = (value: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, "0")
}

export interface Item {
  readonly id: string
  readonly name: string
  readonly value: string
}

export const render = (items: readonly Item[]): string =>
  [...items]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item) => `${item.name}: ${item.value}`)
    .join("\n")

export const textOf = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && "text" in value ? String((value as { text: unknown }).text) : undefined

export const itemsOf = (rows: readonly { readonly id?: unknown; readonly value: unknown }[]): readonly Item[] =>
  rows.flatMap((row) => {
    const value = row.value as { name?: unknown; value?: unknown } | null
    if (value === null || typeof value !== "object") return []
    if (typeof value.name !== "string" || typeof value.value !== "string") return []
    return [{ id: String(row.id ?? keyOf(value.name)), name: value.name, value: value.value }]
  })

export const nameMenu = (items: readonly Item[]): string => items.map((item) => item.name).join("\n")

const preview = (text: string): string => (text.length > 40 ? `${text.slice(0, 40)}…` : text)

export const overLongValueNotice = (name: string, length: number): string =>
  `"${preview(name)}" has ${length} characters, but a memo value is at most ${DURABLE_VALUE_MAX}. Context space ` +
  "is extremely valuable and the area is quoted verbatim into the system prompt, so keep values short. If the " +
  "text needs more room, write it to a file in your scratch folder and set the value to that path instead: a " +
  "memo item is a pointer you can follow, not the place to store prose."

export const nameTooLongNotice = (name: string): string =>
  `A memo name is at most ${DURABLE_NAME_MAX} characters and "${preview(name)}" has ${name.length}. Context ` +
  "space is extremely valuable, and the name is the label the area renders on every turn, so shorten it."

export const areaFullNotice = (items: readonly Item[]): string =>
  `The memo area is full (${items.length} of ${DURABLE_ITEMS_MAX} items). Context space is extremely valuable, so ` +
  "nothing is evicted for you: call `memo_clear NAME` to remove one of the existing memos first, then set this " +
  `one. It currently holds:\n${nameMenu(items)}`
