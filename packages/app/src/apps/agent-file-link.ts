import type { HostFileResolver, HostImage } from "@novaclaw/ui/context/marked"
import { inlineMediaFromFile } from "@novaclaw/session-ui/pierre/media"
import { TICKET_QUERY } from "@novaclaw/schema/ticket"
import { instanceBase, instanceFileReader, instanceMediaNote, instanceTicketMinter } from "./instance-origin"


const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"])

export interface HostFile {
  readonly directory: string
  readonly name: string
  readonly image: boolean
}

const slashes = (raw: string): string => raw.split(SEPARATOR).join("/")

const SEPARATOR = String.fromCharCode(92)

const isAbsolute = (raw: string): boolean => /^[a-zA-Z]:\//.test(raw) || raw.startsWith("/")

const isRemote = (normalised: string): boolean => normalised.startsWith("//")

export interface HostFileOptions {
  readonly remote?: boolean
}

export const hostFile = (href: string | undefined, options: HostFileOptions = {}): HostFile | undefined => {
  const raw = (href ?? "").trim()
  if (raw === "") return undefined
  if (/^(?!file:)[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return undefined
  let stripped = raw
  if (/^file:\/\//i.test(stripped)) {
    stripped = decodeURIComponent(stripped.slice("file://".length))
    if (/^\/[a-zA-Z]:/.test(stripped)) stripped = stripped.slice(1)
  }
  const normalised = slashes(stripped)
  if (!isAbsolute(normalised)) return undefined
  if (isRemote(normalised) && options.remote !== true) return undefined
  const clean = (normalised.split(/[?#]/)[0] ?? "").replace(/\/+$/, "")
  const cut = clean.lastIndexOf("/")
  if (cut <= 0) return undefined
  const name = clean.slice(cut + 1)
  if (name === "") return undefined
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
  return { directory: clean.slice(0, cut), name, image: IMAGE.has(extension) }
}

export const fileUrl = (base: string, file: HostFile, ticket?: string): string =>
  `${base.replace(/\/+$/, "")}/api/fs/read/${encodeURIComponent(file.name)}?location%5Bdirectory%5D=${encodeURIComponent(file.directory)}${ticket ? `&${TICKET_QUERY}=${encodeURIComponent(ticket)}` : ""}`

const MEMO_MAX = 16

const memo = new Map<string, Promise<HostImage>>()

const memoKey = (base: string, file: HostFile): string => [base, file.directory, file.name].join("\n")

const remember = (key: string, read: () => Promise<HostImage>): Promise<HostImage> => {
  const existing = memo.get(key)
  if (existing) {
    memo.delete(key)
    memo.set(key, existing)
    return existing
  }
  const pending = read()
  memo.set(key, pending)
  for (const oldest of memo.keys()) {
    if (memo.size <= MEMO_MAX) break
    memo.delete(oldest)
  }
  return pending
}

export const forgetAgentFileImages = (): void => memo.clear()

const readInline = async (file: HostFile): Promise<HostImage> => {
  const read = instanceFileReader()
  const note = instanceMediaNote()
  if (!read) return { ok: false, reason: "unreadable", note: note || undefined }
  const content = await read(file.directory, file.name).catch(() => undefined)
  const inline = inlineMediaFromFile(content, file.name)
  if (inline.ok) return { ok: true, src: inline.src }
  return { ok: false, reason: inline.reason, note: note || undefined }
}

export const agentFileResolver: HostFileResolver = {
  target: (href) => {
    const file = hostFile(href)
    if (file === undefined) return undefined
    return { name: file.name, image: file.image }
  },
  download: (href) => downloadHostFile(href),
  inline: (href) => {
    const file = hostFile(href)
    if (file === undefined || !file.image) return Promise.resolve<HostImage>({ ok: false, reason: "unreadable" })
    return remember(memoKey(instanceBase(), file), () => readInline(file))
  },
}

export const downloadHostFile = (href: string, options: HostFileOptions = {}): void => {
  const file = hostFile(href, options)
  // ⚠️ `hostFile` again, at CLICK time and with the caller's own options — so `//host/share/x.pdf`
  if (file === undefined) return
  void ticketFor(file).then((ticket) => save(fileUrl(instanceBase(), file, ticket), file.name))
}

const ticketFor = (file: HostFile): Promise<string | undefined> => {
  const mint = instanceTicketMinter()
  if (!mint) return Promise.resolve(undefined)
  return mint(file.directory, file.name).catch(() => undefined)
}

const save = (url: string, name: string): void => {
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = name
  anchor.rel = "noopener"
  anchor.style.display = "none"
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

export const downloadHostPath = (absolute: string): void => downloadHostFile(absolute, { remote: true })
