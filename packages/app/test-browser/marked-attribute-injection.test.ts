import { afterEach, describe, expect, test } from "bun:test"
import { parseWithFileRenderer } from "@novaclaw/ui/context/marked"


const render = (source: string): Promise<string> => parseWithFileRenderer(source)

async function parse(source: string): Promise<HTMLElement> {
  const host = document.createElement("div")
  host.innerHTML = await render(source)
  return host
}

const anchor = (host: HTMLElement) => {
  const element = host.querySelector("a")
  if (!element) throw new Error(`no anchor was rendered from: ${host.innerHTML}`)
  return element
}

const attributeNames = (element: Element) => [...element.attributes].map((item) => item.name).sort()

afterEach(() => {
  document.body.innerHTML = ""
})

describe("a markdown link cannot add an attribute or an element the author never wrote", () => {
  test("🔴 an href cannot close its own attribute and start a handler", async () => {
    const host = await parse('[x](<https://e.com/" onmouseover="alert(1)>)')
    const link = anchor(host)

    expect(link.getAttribute("onmouseover"), "the href broke out and became a live event handler").toBeNull()
    expect(attributeNames(link)).toEqual(["class", "href", "rel", "target"])
    expect(link.getAttribute("href")).toBe('https://e.com/" onmouseover="alert(1)')
    expect(host.textContent?.trim()).toBe("x")
  })

  test("🔴 an href cannot close the tag and open an element inside it", async () => {
    const host = await parse('[x](https://e.com/"><img/src=x/onerror=alert(1)>)')

    expect(host.querySelector("img"), "an element the markdown never contained was rendered").toBeNull()
    expect(anchor(host).getAttribute("href")).toBe('https://e.com/"><img/src=x/onerror=alert(1)>')
    expect(host.textContent?.trim()).toBe("x")
  })

  test("🔴 a title cannot close its own attribute", async () => {
    const host = await parse('[x](https://e.com "a\\" onmouseover=\\"alert(1)")')
    const link = anchor(host)

    expect(link.getAttribute("onmouseover")).toBeNull()
    expect(link.getAttribute("title")).toBe('a" onmouseover="alert(1)')
  })

  test("🔴 a reference definition is the same door, and it is a separate code path in marked", async () => {
    const host = await parse('[x][r]\n\n[r]: <https://e.com/" onmouseover="alert(1)>')
    const link = anchor(host)

    expect(link.getAttribute("onmouseover")).toBeNull()
    expect(attributeNames(link)).toEqual(["class", "href", "rel", "target"])
  })

  test("🔴 an image src and title cannot either", async () => {
    const host = await parse('![alt](<https://e.com/i.png" onerror="alert(1)> "t\\" onload=\\"alert(2)")')
    const image = host.querySelector("img")
    if (!image) throw new Error(`no image was rendered from: ${host.innerHTML}`)

    expect(image.getAttribute("onerror")).toBeNull()
    expect(image.getAttribute("onload")).toBeNull()
    expect(attributeNames(image)).toEqual(["alt", "class", "src", "title"])
  })

  test("🔴 a resolved host file is escaped too — the path it carries is still a value in a string", async () => {
    const html = await parseWithFileRenderer('[report](<https://host/f?q=" onmouseover="alert(1)>)', {
      target: () => ({ name: "out.md", image: false }),
      inline: () => Promise.resolve({ ok: false, reason: "unreadable" as const }),
      download: () => {},
    })
    const host = document.createElement("div")
    host.innerHTML = html
    const link = anchor(host)

    expect(link.getAttribute("onmouseover")).toBeNull()
    expect(attributeNames(link)).toEqual(["class", "data-agent-file", "data-agent-file-path", "download", "href"])
    expect(link.getAttribute("data-agent-file-path")).toBe('https://host/f?q=" onmouseover="alert(1)')
    expect(link.getAttribute("href")).toBe("#")
  })

  test("an ordinary link keeps its real href, title and text", async () => {
    const link = anchor(await parse('[ok](https://e.com/a/b?x=1&y=2 "a title")'))

    expect(link.getAttribute("href")).toBe("https://e.com/a/b?x=1&y=2")
    expect(link.getAttribute("title")).toBe("a title")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noopener noreferrer")
    expect(link.textContent).toBe("ok")
  })

  test("a query string is not double-encoded on the way through", async () => {
    expect(await render("[ok](https://e.com/?a=1&b=2)")).not.toContain("&amp;amp;")
    expect(anchor(await parse("[ok](https://e.com/?a=1&b=2)")).getAttribute("href")).toBe("https://e.com/?a=1&b=2")
  })

  test("an image with no title renders no title attribute at all", async () => {
    const image = (await parse("![alt](https://e.com/i.png)")).querySelector("img")
    expect(image?.hasAttribute("title")).toBe(false)
    expect(image?.getAttribute("alt")).toBe("alt")
  })
})
