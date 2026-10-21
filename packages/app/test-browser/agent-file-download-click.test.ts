import { afterEach, describe, expect, test } from "bun:test"
import { parseWithFileRenderer, type HostFileResolver } from "@novaclaw/ui/context/marked"
import { sanitizeMarkdown } from "@novaclaw/session-ui/markdown-cache"
import { handleAgentFileClick } from "@novaclaw/session-ui/markdown-agent-file"


const saved: string[] = []

const resolver: HostFileResolver = {
  target: (href) =>
    href.startsWith("/tmp/") ? { name: href.slice("/tmp/".length), image: href.endsWith(".png") } : undefined,
  inline: () => Promise.resolve({ ok: false, reason: "unreadable" as const }),
  download: (href) => {
    saved.push(href)
  },
}

const mount = async (markdown: string): Promise<HTMLElement> => {
  const host = document.createElement("div")
  host.innerHTML = sanitizeMarkdown(await parseWithFileRenderer(markdown, resolver))
  document.body.appendChild(host)
  return host
}

const click = (element: Element, getResolver: () => HostFileResolver | undefined = () => resolver): MouseEvent => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true })
  let handled: boolean | undefined
  const listener = (raw: Event) => {
    handled = handleAgentFileClick(raw as MouseEvent, getResolver)
  }
  const root = element.closest("div") ?? element
  root.addEventListener("click", listener)
  element.dispatchEvent(event)
  root.removeEventListener("click", listener)
  expect(handled, "the delegated listener never ran").toBeDefined()
  return event
}

const anchor = (host: HTMLElement): HTMLAnchorElement => {
  const found = host.querySelector<HTMLAnchorElement>("a[data-agent-file]")
  if (!found) throw new Error(`no agent file link in: ${host.innerHTML}`)
  return found
}

afterEach(() => {
  saved.length = 0
  document.body.innerHTML = ""
})

describe("clicking a colleague's file link in the chat", () => {
  test("🔴 the anchor is not fetchable before the click, and the click reaches the host", async () => {
    const host = await mount("Here it is: [report](/tmp/report.pdf)")
    const link = anchor(host)

    expect(link.getAttribute("href")).toBe("#")
    expect(link.getAttribute("data-agent-file-path")).toBe("/tmp/report.pdf")
    expect(link.getAttribute("download")).toBe("report")

    const event = click(link)

    expect(saved).toEqual(["/tmp/report.pdf"])
    expect(event.defaultPrevented).toBe(true)
  })

  test("the handler is DELEGATED — a click on the link's own text reaches it", async () => {
    const host = await mount("[report](/tmp/report.pdf)")
    const inner = anchor(host).firstChild
    click(inner instanceof Element ? inner : anchor(host))

    expect(saved).toEqual(["/tmp/report.pdf"])
  })

  test("an image too large to inline degrades to the same click, not to a route", async () => {
    const host = await mount("![chart](/tmp/huge.png)")
    const link = anchor(host)

    expect(link.getAttribute("href")).toBe("#")
    click(link)

    expect(saved).toEqual(["/tmp/huge.png"])
  })

  test("no resolver wired still swallows the click rather than scrolling the chat away", async () => {
    const host = await mount("[report](/tmp/report.pdf)")

    const event = click(anchor(host), () => undefined)

    expect(saved).toEqual([])
    expect(event.defaultPrevented).toBe(true)
  })

  test("an ordinary link is left alone: not claimed, not prevented, nothing saved", async () => {
    const host = await mount("[docs](https://novaclaw.app)")
    const link = host.querySelector("a")!

    expect(link.getAttribute("href")).toBe("https://novaclaw.app")
    expect(link.hasAttribute("data-agent-file")).toBe(false)

    const event = click(link)

    expect(saved).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  test("a click on ordinary prose saves nothing and is not prevented", async () => {
    const host = await mount("just a sentence")

    const event = click(host.querySelector("p") ?? host)

    expect(saved).toEqual([])
    expect(event.defaultPrevented).toBe(false)
  })

  test("the hook survives the sanitizer", async () => {
    const host = await mount("[report](/tmp/report.pdf)")
    expect(anchor(host).hasAttribute("data-agent-file-path")).toBe(true)
  })
})
