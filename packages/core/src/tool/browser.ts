export * as BrowserTool from "./browser"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { BrowserCdp } from "../browser/client"
import { BrowserLaunch } from "../browser/launch"
import { BrowserPage } from "../browser/page"
import { makeLocationNode } from "../effect/app-node"
import { SessionOrigin } from "../session/origin"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "browser"

export const description =
  "Headless browser: no window, no focus, no pointer. Prefer over computer tool for web. " +
  "open: load url · text: visible text · elements: clickable/typeable items with ids · click, type: act on id; " +
  "type replaces field · key · screenshot · back. Ids from last elements on page; refresh after page changes. " +
  "Own profile, not signed in anywhere; never enter credentials unless human asked. Human's signed-in page: " +
  "computer read_text"

export const Input = Schema.Struct({
  action: Schema.Literals(["open", "text", "elements", "click", "type", "key", "back", "screenshot"]).annotate({
    description: "Action",
  }),
  url: Schema.String.pipe(Schema.optional).annotate({ description: "open: address" }),
  id: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "click, type: id from last `elements`",
  }),
  text: Schema.String.pipe(Schema.optional).annotate({ description: "type: field text" }),
  submit: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "type: press Enter after",
  }),
  key: Schema.String.pipe(Schema.optional).annotate({
    description: "key: Enter, Tab, Escape, Backspace, ArrowUp or ArrowDown",
  }),
  match: Schema.String.pipe(Schema.optional).annotate({
    description: "elements: name filter, case-insensitive",
  }),
}).annotate({ identifier: "BrowserTool.Input" })

const CapturedImage = Schema.Struct({ data: Schema.String, mime: Schema.String })

export const Output = Schema.Struct({
  action: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
  url: Schema.String.pipe(Schema.optional),
  image: CapturedImage.pipe(Schema.optional),
})
export type Output = typeof Output.Type

const StructuredOutput = Schema.Struct({
  action: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
  url: Schema.String.pipe(Schema.optional),
})

export const metadata = {
  sideEffect: "non-idempotent",
  description,
  input: Input,
  output: Output,
  structured: StructuredOutput,
} as const

interface LivePage {
  readonly cdp: BrowserCdp.Cdp
  readonly target: BrowserPage.Target
  readonly port: number
}

const LIVE = new Map<string, LivePage>()
const MAX_PAGES = 8

const alive = async (page: LivePage): Promise<boolean> => {
  try {
    await BrowserPage.evaluate<number>(page.cdp, "1")
    return true
  } catch {
    page.cdp.close()
    await BrowserPage.closeTarget(page.port, page.target.id)
    return false
  }
}

const forget = async (sessionID: string): Promise<void> => {
  const page = LIVE.get(sessionID)
  if (!page) return
  LIVE.delete(sessionID)
  page.cdp.close()
  await BrowserPage.closeTarget(page.port, page.target.id)
}

const pageFor = async (sessionID: string): Promise<LivePage> => {
  const existing = LIVE.get(sessionID)
  if (existing) {
    LIVE.delete(sessionID)
    LIVE.set(sessionID, existing)
    if (await alive(existing)) return existing
  }
  const browser = await BrowserLaunch.ensure()
  const target = await BrowserPage.newTarget(browser.port)
  const cdp = await BrowserCdp.connect(target.socket)
  await cdp.send("Page.enable")
  const page: LivePage = { cdp, target, port: browser.port }
  LIVE.set(sessionID, page)
  while (LIVE.size > MAX_PAGES) {
    const [oldest, entry] = LIVE.entries().next().value as [string, LivePage]
    LIVE.delete(oldest)
    entry.cdp.close()
    await BrowserPage.closeTarget(browser.port, entry.target.id)
  }
  return page
}

const framed = (source: string, body: string): string => SessionOrigin.externalContentFrame(source) + body

const shown = (url: string): string => (url.length <= 120 ? url : `${url.slice(0, 117)}...`)

const identifier = (input: typeof Input.Type): number => {
  if (input.id === undefined || input.id === null || !Number.isFinite(Number(input.id)))
    throw new Error(`${input.action} needs an id from the last elements result`)
  return Math.trunc(Number(input.id))
}

const target = (input: typeof Input.Type): string => {
  const raw = (input.url ?? "").trim()
  if (raw === "") throw new Error("open needs a url")
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`"${raw}" is not an absolute URL; give an address like https://example.com/`)
  }
  if (!["http:", "https:", "data:"].includes(parsed.protocol))
    throw new Error(
      `refusing a ${parsed.protocol} address. The browser may open http, https and data pages only: file: would read ` +
        "this machine's disk without the file tools' permissions.",
    )
  return parsed.toString()
}

const pressed = (input: typeof Input.Type): string => {
  const key = (input.key ?? "").trim()
  if (key === "") throw new Error("key needs one of Enter, Tab, Escape, Backspace, ArrowUp, ArrowDown")
  return key
}

export const run = async (input: typeof Input.Type, sessionID: string): Promise<Output> => {
  const url = input.action === "open" ? target(input) : undefined
  const id = input.action === "click" || input.action === "type" ? identifier(input) : undefined
  const key = input.action === "key" ? pressed(input) : undefined
  const page = await pageFor(sessionID)

  switch (input.action) {
    case "open": {
      const title = await BrowserPage.navigate(page.cdp, url!)
      const at = await BrowserPage.location(page.cdp)
      return {
        action: "open",
        ok: true,
        url: at,
        detail: `Opened ${shown(at)} — "${title}". Call elements to see what can be clicked, or text to read it.`,
      }
    }
    case "text": {
      const at = await BrowserPage.location(page.cdp)
      const body = await BrowserPage.text(page.cdp)
      return {
        action: "text",
        ok: true,
        url: at,
        detail: body === "" ? `${shown(at)} has no visible text.` : framed(`visible text of ${shown(at)}`, body),
      }
    }
    case "elements": {
      const at = await BrowserPage.location(page.cdp)
      const found = await BrowserPage.snapshot(page.cdp, input.match)
      if (found.length === 0)
        return {
          action: "elements",
          ok: true,
          url: at,
          detail:
            input.match === undefined || input.match.trim() === ""
              ? `${shown(at)} exposes nothing to click or type into. Use text or screenshot instead.`
              : `Nothing on ${shown(at)} matching "${input.match}" is in view.`,
        }
      const lines = found.map((element) => `${element.id} ${element.role} "${element.name}"`)
      return {
        action: "elements",
        ok: true,
        url: at,
        detail: framed(
          `clickable elements of ${shown(at)}`,
          [`id role "name" — pass an id to click or type.`, ...lines, "Ids belong to this page and this listing."].join("\n"),
        ),
      }
    }
    case "click": {
      const before = await BrowserPage.location(page.cdp)
      await BrowserPage.click(page.cdp, id!)
      const at = await BrowserPage.location(page.cdp)
      const title = await BrowserPage.evaluate<string>(page.cdp, "document.title")
      return {
        action: "click",
        ok: true,
        url: at,
        detail:
          `Clicked element ${id}. The page is now at ${shown(at)} — "${title}".` +
          (at === before ? " If that did nothing, call elements again and pick another one." : " Call elements again before the next click."),
      }
    }
    case "type": {
      const value = input.text ?? ""
      await BrowserPage.type(page.cdp, id!, value)
      if (input.submit === true) await BrowserPage.press(page.cdp, "Enter")
      const at = await BrowserPage.location(page.cdp)
      const typed = value.length <= 160 ? value : `${value.slice(0, 160)}…`
      return {
        action: "type",
        ok: true,
        url: at,
        detail: `Put "${typed}" in element ${id}${input.submit === true ? " and pressed Enter" : ""}. The page is now at ${shown(at)}.`,
      }
    }
    case "key": {
      await BrowserPage.press(page.cdp, key!)
      const at = await BrowserPage.location(page.cdp)
      const title = await BrowserPage.evaluate<string>(page.cdp, "document.title")
      return { action: "key", ok: true, url: at, detail: `Pressed ${key}. The page is now at ${shown(at)} — "${title}".` }
    }
    case "back": {
      await BrowserPage.back(page.cdp)
      const at = await BrowserPage.location(page.cdp)
      return { action: "back", ok: true, url: at, detail: `Went back to ${shown(at)}. Call elements again if you need to click.` }
    }
    case "screenshot": {
      const bytes = await BrowserPage.screenshot(page.cdp)
      const at = await BrowserPage.location(page.cdp)
      return {
        action: "screenshot",
        ok: true,
        url: at,
        detail: `Screenshot of ${shown(at)}, attached below.`,
        image: { data: Buffer.from(bytes).toString("base64"), mime: "image/jpeg" },
      }
    }
  }
}

export const toModelContent = (output: Output): ReadonlyArray<Tool.Content> =>
  output.image === undefined
    ? [{ type: "text", text: output.detail }]
    : [
        { type: "text", text: output.detail },
        { type: "file", data: output.image.data, mime: output.image.mime },
      ]

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toStructuredOutput: ({ output }) => ({
              action: output.action,
              ok: output.ok,
              detail: output.detail,
              ...(output.url === undefined ? {} : { url: output.url }),
            }),
            toModelOutput: ({ output }) => toModelContent(output as Output),
            execute: (input, context) =>
              Effect.tryPromise({
                try: () => run(input, context.sessionID),
                catch: (error) =>
                  new ToolFailure({ message: error instanceof Error ? `browser: ${error.message}` : `browser: ${String(error)}` }),
              }),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/browser",
  layer,
  deps: [ToolRegistry.node],
})

export const forgetSession = forget
