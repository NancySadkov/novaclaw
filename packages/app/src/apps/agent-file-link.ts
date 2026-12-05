import type { HostFileResolver, HostImage } from "@novaclaw/ui/context/marked"
import { INLINE_MEDIA_LIMIT_CHARS, inlineMediaFromFile } from "@novaclaw/session-ui/pierre/media"
import { TICKET_QUERY } from "@novaclaw/schema/ticket"
import { instanceBase, instanceFileReader, instanceMediaNote, instanceTicketMinter } from "./instance-origin"


const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"])
const AUDIO: Readonly<Record<string, string>> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
}
const VIDEO: Readonly<Record<string, string>> = { mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" }

export const PLAYER_CLASS = "agent-file-player"

export interface HostFile {
  readonly directory: string
  readonly name: string
  readonly image: boolean
  readonly media?: { readonly kind: "audio" | "video"; readonly mime: string }
}

const slashes = (raw: string): string => raw.split(SEPARATOR).join("/")

const SEPARATOR = String.fromCharCode(92)

const isAbsolute = (raw: string): boolean => /^[a-zA-Z]:\//.test(raw) || raw.startsWith("/")

const isRemote = (normalised: string): boolean => normalised.startsWith("//")

export interface HostFileOptions {
  readonly remote?: boolean
}

let directoryBase: string | undefined

/** The folder an agent's relative markdown path is relative to: its session's working folder. */
export const setAgentFileDirectory = (directory: string | undefined): void => {
  const normalised = directory === undefined ? "" : slashes(directory.trim()).replace(/\/+$/, "")
  directoryBase = normalised === "" ? undefined : normalised
}

const within = (base: string, relative: string): string | undefined => {
  const parts = base.split("/")
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === ".." || segment.includes(":")) return undefined
    parts.push(segment)
  }
  return parts.join("/")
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
  let normalised = slashes(stripped)
  if (!isAbsolute(normalised) && directoryBase !== undefined) {
    const joined = within(directoryBase, normalised)
    if (joined === undefined) return undefined
    normalised = joined
  }
  if (!isAbsolute(normalised)) return undefined
  if (isRemote(normalised) && options.remote !== true) return undefined
  const clean = (normalised.split(/[?#]/)[0] ?? "").replace(/\/+$/, "")
  const cut = clean.lastIndexOf("/")
  if (cut <= 0) return undefined
  const name = clean.slice(cut + 1)
  if (name === "") return undefined
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
  const media = AUDIO[extension]
    ? { kind: "audio" as const, mime: AUDIO[extension] }
    : VIDEO[extension]
      ? { kind: "video" as const, mime: VIDEO[extension] }
      : undefined
  return { directory: clean.slice(0, cut), name, image: IMAGE.has(extension), ...(media ? { media } : {}) }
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
  if (inline.reason === "oversize") {
    const reduced = await reducedPreview(content)
    if (reduced !== undefined) return { ok: true, src: reduced }
  }
  return { ok: false, reason: inline.reason, note: note || undefined }
}

const PREVIEW_SIDES = [1280, 960, 640]
const PREVIEW_QUALITY = 0.85

const reducedPreview = async (content: unknown): Promise<string | undefined> => {
  if (typeof createImageBitmap !== "function" || typeof content !== "object" || content === null) return undefined
  const record = content as { readonly content?: unknown; readonly encoding?: unknown; readonly mimeType?: unknown }
  if (record.encoding !== "base64" || typeof record.content !== "string" || typeof record.mimeType !== "string")
    return undefined
  if (!record.mimeType.startsWith("image/")) return undefined
  const bytes = decodeBase64(record.content)
  if (bytes === undefined) return undefined
  const bitmap = await createImageBitmap(new Blob([bytes], { type: record.mimeType })).catch(() => undefined)
  if (bitmap === undefined) return undefined
  try {
    for (const side of PREVIEW_SIDES) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const surface = canvas.getContext("2d")
      if (surface === null) return undefined
      surface.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const preview = canvas.toDataURL("image/webp", PREVIEW_QUALITY)
      if (preview.startsWith("data:image/") && preview.length <= INLINE_MEDIA_LIMIT_CHARS) return preview
    }
    return undefined
  } catch {
    return undefined
  } finally {
    bitmap.close()
  }
}

const decodeBase64 = (encoded: string): Uint8Array<ArrayBuffer> | undefined => {
  try {
    const raw = atob(encoded)
    const bytes = new Uint8Array(raw.length)
    for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index)
    return bytes
  } catch {
    return undefined
  }
}

export const mediaBlob = async (file: HostFile): Promise<Blob | undefined> => {
  const read = instanceFileReader()
  if (!read || !file.media) return undefined
  const content = await read(file.directory, file.name).catch(() => undefined)
  if (!content || content.encoding !== "base64" || typeof content.content !== "string") return undefined
  const bytes = decodeBase64(content.content)
  return bytes === undefined ? undefined : new Blob([bytes], { type: file.media.mime })
}

export interface PlayerLabels {
  readonly save: string
}

let playerLabels: PlayerLabels = { save: "Save the file" }

export const setAgentFilePlayerLabels = (labels: PlayerLabels): void => {
  playerLabels = labels
}

export const playHostFile = async (href: string, anchor: HTMLElement, autoplay = true): Promise<void> => {
  const open = anchor.nextElementSibling
  if (open instanceof HTMLElement && open.classList.contains(PLAYER_CLASS)) {
    open.querySelector<HTMLMediaElement>("audio, video")?.pause()
    open.remove()
    return
  }
  const file = hostFile(href)
  if (file?.media === undefined) return downloadHostFile(href)
  const blob = await mediaBlob(file)
  if (blob === undefined || !anchor.isConnected) {
    if (blob === undefined) downloadHostFile(href)
    return
  }
  const url = URL.createObjectURL(blob)
  const holder = document.createElement("span")
  holder.className = PLAYER_CLASS
  const player = document.createElement(file.media.kind)
  player.controls = true
  player.autoplay = autoplay
  player.src = url
  player.setAttribute("aria-label", file.name)
  const save = document.createElement("button")
  save.type = "button"
  save.textContent = playerLabels.save
  save.addEventListener("click", () => downloadHostFile(href))
  holder.append(player, save)
  anchor.insertAdjacentElement("afterend", holder)
  const release = new MutationObserver(() => {
    if (holder.isConnected) return
    URL.revokeObjectURL(url)
    release.disconnect()
  })
  release.observe(document.body, { childList: true, subtree: true })
}

export const agentFileResolver: HostFileResolver = {
  target: (href) => {
    const file = hostFile(href)
    if (file === undefined) return undefined
    return { name: file.name, image: file.image, ...(file.media ? { media: file.media.kind } : {}) }
  },
  download: (href) => downloadHostFile(href),
  play: (href, anchor, options) => void playHostFile(href, anchor, options?.autoplay ?? true),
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
