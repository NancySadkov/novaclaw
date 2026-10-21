import { describe, expect, test } from "bun:test"
import { marked } from "marked"
import { fileRenderer } from "./marked"


const render = (source: string): string =>
  marked.use({ renderer: fileRenderer() }).parse(source, { async: false }) as string

const BREAKOUT = '[x](https://e.com "a\\" onmouseover=\\"alert(1)")'

describe("link and image attributes are escaped at the point they are built", () => {
  test("🔴 a link title cannot close its attribute and add a handler", () => {
    const out = render(BREAKOUT)
    expect(out, "the title broke out of its attribute — this is an injected event handler").not.toContain(
      'onmouseover="alert(1)"',
    )
    expect(out, "the payload vanished entirely, so this test is not exercising what it claims").toContain("&quot;")
  })

  test("🔴 an image title cannot either", () => {
    const out = render('![x](https://e.com/i.png "a\\" onerror=\\"alert(1)")')
    expect(out).not.toContain('onerror="alert(1)"')
    expect(out).toContain("&quot;")
  })

  test("an image's alt text is escaped too", () => {
    const out = render('![a" onerror="alert(1)](https://e.com/i.png)')
    expect(out).not.toContain('onerror="alert(1)"')
  })

  test("ordinary links and images still render, and a query string is not double-encoded", () => {
    const link = render("[ok](https://e.com/?a=1&b=2)")
    expect(link).toContain('class="external-link"')
    expect(link).toContain('target="_blank"')
    expect(link).toContain("ok")
    expect(link, "the href was escaped twice — `&amp;amp;` reaches the browser as a literal `&amp;`").not.toContain(
      "&amp;amp;",
    )

    const image = render('![alt](https://e.com/i.png "a title")')
    expect(image).toContain('class="agent-file-image"')
    expect(image).toContain('alt="alt"')
    expect(image).toContain('title="a title"')
  })

  test("a resolved host file becomes a download link whose PATH is escaped", () => {
    const out = marked
      .use({
        renderer: fileRenderer({
          target: () => ({ name: "out.md", image: false }),
          inline: () => Promise.resolve({ ok: false, reason: "unreadable" as const }),
          download: () => {},
        }),
      })
      .parse('[report](<https://host/f?q="x>)', { async: false }) as string
    expect(out).toContain('data-agent-file="true"')
    expect(out).toContain('href="#"')
    expect(out, "the resolved path was interpolated raw").not.toContain('?q="x')
    expect(out).toContain("&quot;")
  })
})
