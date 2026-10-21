export * as XmlText from "./xml-text"

export const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")

export const neutralizeSentinels = (text: string, sentinels: ReadonlyArray<string>): string =>
  sentinels.reduce(
    (carried, tag) => carried.replaceAll(tag, tag.replace("<", "&lt;")),
    text,
  )
