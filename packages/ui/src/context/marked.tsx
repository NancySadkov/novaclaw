import { marked, Marked, type MarkedExtension, type Token, type Tokens } from "marked"
import markedShiki from "marked-shiki"
import katex from "katex"
import { bundledLanguages, type BundledLanguage } from "shiki/langs"
import { createSimpleContext } from "./helper"
import { findMathSpans, render as renderMath } from "../util/math-latex"
import { escapeHtml } from "../util/html"
import { getSharedHighlighter, registerCustomTheme, ThemeRegistrationResolved } from "@pierre/diffs"

export const NovaClawTheme = {
  name: "NovaClaw",
  bg: "var(--color-background-stronger)",
  fg: "var(--text-base)",
  colors: {
    "editor.background": "var(--color-background-stronger)",
    "editor.foreground": "var(--text-base)",
    "gitDecoration.addedResourceForeground": "var(--syntax-diff-add)",
    "gitDecoration.deletedResourceForeground": "var(--syntax-diff-delete)",
    "gitDecoration.modifiedResourceForeground": "var(--syntax-diff-unknown)",
    // "gitDecoration.conflictingResourceForeground": "#ffca00",
    // "gitDecoration.modifiedResourceForeground": "#1a76d4",
    // "gitDecoration.untrackedResourceForeground": "#00cab1",
    // "gitDecoration.ignoredResourceForeground": "#84848A",
    // "terminal.titleForeground": "#adadb1",
    // "terminal.titleInactiveForeground": "#84848A",
    // "terminal.background": "#141415",
    // "terminal.foreground": "#adadb1",
    // "terminal.ansiBlack": "#141415",
    // "terminal.ansiRed": "#ff2e3f",
    // "terminal.ansiGreen": "#0dbe4e",
    // "terminal.ansiYellow": "#ffca00",
    // "terminal.ansiBlue": "#008cff",
    // "terminal.ansiMagenta": "#c635e4",
    // "terminal.ansiCyan": "#08c0ef",
    // "terminal.ansiWhite": "#c6c6c8",
    // "terminal.ansiBrightBlack": "#141415",
    // "terminal.ansiBrightRed": "#ff2e3f",
    // "terminal.ansiBrightGreen": "#0dbe4e",
    // "terminal.ansiBrightYellow": "#ffca00",
    // "terminal.ansiBrightBlue": "#008cff",
    // "terminal.ansiBrightMagenta": "#c635e4",
    // "terminal.ansiBrightCyan": "#08c0ef",
    // "terminal.ansiBrightWhite": "#c6c6c8",
  },
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment", "string.comment"],
      settings: {
        foreground: "var(--syntax-comment)",
      },
    },
    {
      scope: ["entity.other.attribute-name"],
      settings: {
        foreground: "var(--syntax-property)", // maybe attribute
      },
    },
    {
      scope: ["constant", "entity.name.constant", "variable.other.constant", "variable.language", "entity"],
      settings: {
        foreground: "var(--syntax-constant)",
      },
    },
    {
      scope: ["entity.name", "meta.export.default", "meta.definition.variable"],
      settings: {
        foreground: "var(--syntax-type)",
      },
    },
    {
      scope: ["meta.object.member"],
      settings: {
        foreground: "var(--syntax-primitive)",
      },
    },
    {
      scope: [
        "variable.parameter.function",
        "meta.jsx.children",
        "meta.block",
        "meta.tag.attributes",
        "entity.name.constant",
        "meta.embedded.expression",
        "meta.template.expression",
        "string.other.begin.yaml",
        "string.other.end.yaml",
      ],
      settings: {
        foreground: "var(--syntax-punctuation)",
      },
    },
    {
      scope: ["entity.name.function", "support.type.primitive"],
      settings: {
        foreground: "var(--syntax-primitive)",
      },
    },
    {
      scope: ["support.class.component"],
      settings: {
        foreground: "var(--syntax-type)",
      },
    },
    {
      scope: "keyword",
      settings: {
        foreground: "var(--syntax-keyword)",
      },
    },
    {
      scope: [
        "keyword.operator",
        "storage.type.function.arrow",
        "punctuation.separator.key-value.css",
        "entity.name.tag.yaml",
        "punctuation.separator.key-value.mapping.yaml",
      ],
      settings: {
        foreground: "var(--syntax-operator)",
      },
    },
    {
      scope: ["storage", "storage.type"],
      settings: {
        foreground: "var(--syntax-keyword)",
      },
    },
    {
      scope: ["storage.modifier.package", "storage.modifier.import", "storage.type.java"],
      settings: {
        foreground: "var(--syntax-primitive)",
      },
    },
    {
      scope: [
        "string",
        "punctuation.definition.string",
        "string punctuation.section.embedded source",
        "entity.name.tag",
      ],
      settings: {
        foreground: "var(--syntax-string)",
      },
    },
    {
      scope: "support",
      settings: {
        foreground: "var(--syntax-primitive)",
      },
    },
    {
      scope: ["support.type.object.module", "variable.other.object", "support.type.property-name.css"],
      settings: {
        foreground: "var(--syntax-object)",
      },
    },
    {
      scope: "meta.property-name",
      settings: {
        foreground: "var(--syntax-property)",
      },
    },
    {
      scope: "variable",
      settings: {
        foreground: "var(--syntax-variable)",
      },
    },
    {
      scope: "variable.other",
      settings: {
        foreground: "var(--syntax-variable)",
      },
    },
    {
      scope: [
        "invalid.broken",
        "invalid.illegal",
        "invalid.unimplemented",
        "invalid.deprecated",
        "message.error",
        "markup.deleted",
        "meta.diff.header.from-file",
        "punctuation.definition.deleted",
        "brackethighlighter.unmatched",
        "token.error-token",
      ],
      settings: {
        foreground: "var(--syntax-critical)",
      },
    },
    {
      scope: "carriage-return",
      settings: {
        foreground: "var(--syntax-keyword)",
      },
    },
    {
      scope: "string source",
      settings: {
        foreground: "var(--syntax-variable)",
      },
    },
    {
      scope: "string variable",
      settings: {
        foreground: "var(--syntax-constant)",
      },
    },
    {
      scope: [
        "source.regexp",
        "string.regexp",
        "string.regexp.character-class",
        "string.regexp constant.character.escape",
        "string.regexp source.ruby.embedded",
        "string.regexp string.regexp.arbitrary-repitition",
        "string.regexp constant.character.escape",
      ],
      settings: {
        foreground: "var(--syntax-regexp)",
      },
    },
    {
      scope: "support.constant",
      settings: {
        foreground: "var(--syntax-primitive)",
      },
    },
    {
      scope: "support.variable",
      settings: {
        foreground: "var(--syntax-variable)",
      },
    },
    {
      scope: "meta.module-reference",
      settings: {
        foreground: "var(--syntax-info)",
      },
    },
    {
      scope: "punctuation.definition.list.begin.markdown",
      settings: {
        foreground: "var(--syntax-punctuation)",
      },
    },
    {
      scope: ["markup.heading", "markup.heading entity.name"],
      settings: {
        fontStyle: "bold",
        foreground: "var(--syntax-info)",
      },
    },
    {
      scope: "markup.quote",
      settings: {
        foreground: "var(--syntax-info)",
      },
    },
    {
      scope: "markup.italic",
      settings: {
        fontStyle: "italic",
        // foreground: "",
      },
    },
    {
      scope: "markup.bold",
      settings: {
        fontStyle: "bold",
        foreground: "var(--text-strong)",
      },
    },
    {
      scope: [
        "markup.raw",
        "markup.inserted",
        "meta.diff.header.to-file",
        "punctuation.definition.inserted",
        "markup.changed",
        "punctuation.definition.changed",
        "markup.ignored",
        "markup.untracked",
      ],
      settings: {
        foreground: "var(--text-base)",
      },
    },
    {
      scope: "meta.diff.range",
      settings: {
        fontStyle: "bold",
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: "meta.diff.header",
      settings: {
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: "meta.separator",
      settings: {
        fontStyle: "bold",
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: "meta.output",
      settings: {
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: "meta.export.default",
      settings: {
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: [
        "brackethighlighter.tag",
        "brackethighlighter.curly",
        "brackethighlighter.round",
        "brackethighlighter.square",
        "brackethighlighter.angle",
        "brackethighlighter.quote",
      ],
      settings: {
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: ["constant.other.reference.link", "string.other.link"],
      settings: {
        fontStyle: "underline",
        foreground: "var(--syntax-unknown)",
      },
    },
    {
      scope: "token.info-token",
      settings: {
        foreground: "var(--syntax-info)",
      },
    },
    {
      scope: "token.warn-token",
      settings: {
        foreground: "var(--syntax-warning)",
      },
    },
    {
      scope: "token.debug-token",
      settings: {
        foreground: "var(--syntax-info)",
      },
    },
  ],
  semanticTokenColors: {
    comment: "var(--syntax-comment)",
    string: "var(--syntax-string)",
    number: "var(--syntax-constant)",
    regexp: "var(--syntax-regexp)",
    keyword: "var(--syntax-keyword)",
    variable: "var(--syntax-variable)",
    parameter: "var(--syntax-variable)",
    property: "var(--syntax-property)",
    function: "var(--syntax-primitive)",
    method: "var(--syntax-primitive)",
    type: "var(--syntax-type)",
    class: "var(--syntax-type)",
    namespace: "var(--syntax-type)",
    enumMember: "var(--syntax-primitive)",
    "variable.constant": "var(--syntax-constant)",
    "variable.defaultLibrary": "var(--syntax-unknown)",
  },
} as unknown as ThemeRegistrationResolved

registerCustomTheme("NovaClaw", () => Promise.resolve(NovaClawTheme))

const katexRender = (tex: string, options: { displayMode: boolean; throwOnError: boolean }): string =>
  katex.renderToString(tex, options)

const escapeAttribute = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const attr = (name: string, value: string | null | undefined): string =>
  value === null || value === undefined || value === "" ? "" : ` ${name}="${escapeAttribute(value)}"`

const flagAttr = (name: string, value: string | null | undefined): string =>
  ` ${name}="${escapeAttribute(value ?? "")}"`

export function markedMath() {
  const claim = (src: string, display: boolean) => {
    const span = findMathSpans(src)[0]
    if (!span || span.start !== 0 || span.display !== display) return undefined
    return span
  }
  const html = (body: string, display: boolean, raw: string) => {
    const result = renderMath(body, { display, katex: katexRender })
    return result.ok ? result.html : escapeHtml(raw)
  }
  return {
    extensions: [
      {
        name: "novaclawMathBlock",
        level: "block" as const,
        start: (src: string) => {
          const at = src.search(/\$\$|\\\[|\\begin\{/)
          return at === -1 ? undefined : at
        },
        tokenizer(src: string) {
          const span = claim(src, true)
          if (!span) return undefined
          return { type: "novaclawMathBlock", raw: src.slice(0, span.end), text: span.body }
        },
        renderer(token: { raw: string; text: string }) {
          return html(token.text, true, token.raw)
        },
      },
      {
        name: "novaclawMathInline",
        level: "inline" as const,
        start: (src: string) => {
          const at = src.search(/\$|\\\(/)
          return at === -1 ? undefined : at
        },
        tokenizer(src: string) {
          const span = claim(src, false)
          if (!span) return undefined
          return { type: "novaclawMathInline", raw: src.slice(0, span.end), text: span.body }
        },
        renderer(token: { raw: string; text: string }) {
          return html(token.text, false, token.raw)
        },
      },
    ],
  }
}

const LONE_TILDE = /^~(?!~)/

export function markedVisceralTilde(): MarkedExtension {
  return {
    extensions: [
      {
        name: "novaclawLoneTilde",
        level: "inline",
        start: (src: string) => {
          const at = src.search(/~/)
          return at === -1 ? undefined : at
        },
        tokenizer: (src: string) => (LONE_TILDE.test(src) ? { type: "text", raw: "~", text: "~" } : undefined),
      },
    ],
  }
}

export const AGENT_FILE_PATH_ATTRIBUTE = "data-agent-file-path"

export const AGENT_MEDIA_ATTRIBUTE = "data-agent-media"

export interface HostFileTarget {
  readonly name: string
  readonly image: boolean
  readonly media?: "audio" | "video"
}

export type HostImage =
  | { readonly ok: true; readonly src: string }
  | {
      readonly ok: false
      readonly reason: "oversize" | "unreadable"
      readonly note?: string
    }

type HostImageSlot = { novaclawHostImage?: HostImage }

const stashHostImage = (token: Tokens.Image, image: HostImage): void => {
  ;(token as Tokens.Image & HostImageSlot).novaclawHostImage = image
}

const stashedHostImage = (token: Tokens.Image): HostImage | undefined =>
  (token as Tokens.Image & HostImageSlot).novaclawHostImage

export interface HostFileResolver {
  readonly target: (href: string) => HostFileTarget | undefined
  readonly inline: (href: string) => Promise<HostImage>
  readonly download: (href: string) => void
  readonly play?: (href: string, anchor: HTMLElement, options?: { readonly autoplay?: boolean }) => void
}

export const hostImagePrepass =
  (resolveFile: () => HostFileResolver | undefined) =>
  async (token: Token): Promise<void> => {
    if (token.type !== "image") return
    const resolver = resolveFile()
    if (!resolver) return
    const image = token as Tokens.Image
    if (!resolver.target(image.href)?.image) return
    stashHostImage(image, await resolver.inline(image.href))
  }

export const fileRenderer = (resolveFile?: HostFileResolver) => ({
  link({ href, title, text }: Tokens.Link): string {
    const local = resolveFile?.target(href)
    if (local)
      return `<a href="#"${attr("title", title)} class="agent-file-link"${flagAttr("download", text)} data-agent-file="true"${attr(AGENT_FILE_PATH_ATTRIBUTE, href)}${local.media ? attr(AGENT_MEDIA_ATTRIBUTE, local.media) : ""}>${text}</a>`
    return `<a${attr("href", href)}${attr("title", title)} class="external-link" target="_blank" rel="noopener noreferrer">${text}</a>`
  },
  image(token: Tokens.Image): string {
    const { href, title, text } = token
    const local = resolveFile?.target(href)
    if (!local?.image)
      return `<img${attr("src", href)}${flagAttr("alt", text)}${attr("title", title)} class="agent-file-image" />`

    const inlined = stashedHostImage(token)
    if (inlined?.ok)
      return (
        `<span class="agent-file-figure"><img${attr("src", inlined.src)}${flagAttr("alt", text)}${attr("title", title)} class="agent-file-image" />` +
        `<a href="#" class="agent-file-link agent-file-save"${flagAttr("download", local.name)} data-agent-file="true"${attr(AGENT_FILE_PATH_ATTRIBUTE, href)}>${escapeHtml(local.name)}</a></span>`
      )

    const label = text === "" ? escapeHtml(local.name) : text
    const anchor = `<a href="#"${attr("title", title)} class="agent-file-link"${flagAttr("download", local.name)} data-agent-file="true"${attr(AGENT_FILE_PATH_ATTRIBUTE, href)}${attr("data-agent-file-inline", inlined?.reason ?? "unreadable")}>${label}</a>`
    return inlined?.note ? `${anchor}<span class="agent-file-note">${escapeHtml(inlined.note)}</span>` : anchor
  },
})

export const parseWithFileRenderer = (markdown: string, resolveFile?: HostFileResolver): Promise<string> =>
  Promise.resolve(
    new Marked(
      {
        renderer: fileRenderer(resolveFile),
        async: true,
        walkTokens: hostImagePrepass(() => resolveFile),
      },
      markedVisceralTilde(),
    ).parse(markdown),
  )

export const {
  use: useMarked,
  provider: MarkedProvider,
  context: MarkedContext,
} = createSimpleContext({
  name: "Marked",
  init: (props: { resolveFile?: HostFileResolver }) => {
    const jsParser = marked.use(
      {
        renderer: fileRenderer(props.resolveFile),
        async: true,
        walkTokens: hostImagePrepass(() => props.resolveFile),
      },
      markedMath(),
      markedVisceralTilde(),
      markedShiki({
        async highlight(code, lang) {
          const highlighter = await getSharedHighlighter({
            themes: ["NovaClaw"],
            langs: [],
            preferredHighlighter: "shiki-wasm",
          })
          if (!(lang in bundledLanguages)) {
            lang = "text"
          }
          if (!highlighter.getLoadedLanguages().includes(lang)) {
            await highlighter.loadLanguage(lang as BundledLanguage)
          }
          return highlighter.codeToHtml(code, {
            lang: lang || "text",
            theme: "NovaClaw",
            tabindex: false,
          })
        },
      }),
    )

    return { parser: jsParser, resolveFile: () => props.resolveFile }
  },
})
