
import { displayPath } from "../util/path"

export interface FileType {
  readonly format: string
  readonly description: string
}

const MAGICS: ReadonlyArray<{
  readonly magic: ReadonlyArray<number>
  readonly offset?: number
  readonly type: FileType
}> = [
  { magic: [0x7f, 0x45, 0x4c, 0x46], type: { format: "ELF", description: "ELF executable / shared object / core" } },
  { magic: [0x4d, 0x5a], type: { format: "PE", description: "Windows PE/DOS executable (MZ)" } },
  { magic: [0xca, 0xfe, 0xba, 0xbe], type: { format: "Mach-O", description: "Mach-O universal (fat) binary" } },
  { magic: [0xcf, 0xfa, 0xed, 0xfe], type: { format: "Mach-O", description: "Mach-O 64-bit executable" } },
  { magic: [0x25, 0x50, 0x44, 0x46], type: { format: "PDF", description: "PDF document" } },
  {
    magic: [0x50, 0x4b, 0x03, 0x04],
    type: { format: "ZIP", description: "ZIP archive (also jar / docx / xlsx / apk)" },
  },
  { magic: [0x1f, 0x8b], type: { format: "gzip", description: "gzip-compressed data" } },
  { magic: [0x42, 0x5a, 0x68], type: { format: "bzip2", description: "bzip2-compressed data" } },
  { magic: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00], type: { format: "xz", description: "xz-compressed data" } },
  { magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], type: { format: "PNG", description: "PNG image" } },
  { magic: [0xff, 0xd8, 0xff], type: { format: "JPEG", description: "JPEG image" } },
  { magic: [0x47, 0x49, 0x46, 0x38], type: { format: "GIF", description: "GIF image" } },
  { magic: [0x00, 0x61, 0x73, 0x6d], type: { format: "WASM", description: "WebAssembly module" } },
  {
    magic: [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66],
    type: { format: "SQLite", description: "SQLite 3 database" },
  },
  { magic: [0x75, 0x73, 0x74, 0x61, 0x72], offset: 0x101, type: { format: "tar", description: "tar archive" } },
  {
    magic: [0x43, 0x44, 0x30, 0x30, 0x31],
    offset: 0x8001,
    type: { format: "ISO 9660", description: "ISO 9660 CD/DVD image" },
  },
]

function matchesAt(bytes: Uint8Array, magic: ReadonlyArray<number>, offset: number): boolean {
  if (offset + magic.length > bytes.length) return false
  for (let i = 0; i < magic.length; i++) if (bytes[offset + i] !== magic[i]) return false
  return true
}

export function detectFileType(bytes: Uint8Array): FileType | undefined {
  for (const entry of MAGICS) if (matchesAt(bytes, entry.magic, entry.offset ?? 0)) return entry.type
  return undefined
}

const HEX_DIGITS = "0123456789abcdef"
const hex2 = (byte: number): string => HEX_DIGITS[(byte >> 4) & 0xf] + HEX_DIGITS[byte & 0xf]
const hexOffset = (n: number): string => n.toString(16).padStart(8, "0")

export function hexDump(bytes: Uint8Array, baseOffset = 0): string {
  const lines: string[] = []
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16)
    const cells: string[] = []
    let ascii = ""
    for (let j = 0; j < row.length; j++) {
      const byte = row[j]
      cells.push(hex2(byte))
      ascii += byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : "."
    }
    lines.push(`${cells.join(" ")} ; @${hexOffset(baseOffset + i)} ${ascii}`)
  }
  return lines.join("\n")
}

export class HexParseError extends Error {
  constructor(
    readonly token: string,
    readonly line: number,
  ) {
    super(
      `Invalid hex byte "${token}" on line ${line}. Write each byte as two hex digits — ` +
        `"4d", "0x4d", "4dh" and "4d-h" are all accepted; anything after ";" on a line is a comment.`,
    )
  }
}

const BYTE_TOKEN = /^(?:0x)?([0-9a-f]{1,2})(?:-?h)?$/i

export function parseHexInput(text: string): Uint8Array {
  const out: number[] = []
  const lines = text.split(/\r?\n/)
  for (let n = 0; n < lines.length; n++) {
    const semicolon = lines[n].indexOf(";")
    const code = semicolon === -1 ? lines[n] : lines[n].slice(0, semicolon)
    for (const token of code.split(/\s+/)) {
      if (!token) continue
      const match = BYTE_TOKEN.exec(token)
      if (!match) throw new HexParseError(token, n + 1)
      out.push(parseInt(match[1], 16))
    }
  }
  return Uint8Array.from(out)
}

export function binaryNote(resource: string, size: number | undefined, type: FileType | undefined): string {
  const what = type ? `${type.format} — ${type.description}` : "unrecognized binary data"
  const bytes = size === undefined ? "" : `${size} bytes; `
  return (
    `"${displayPath(resource)}" is a binary file (${bytes}${what}), not text. ` +
    `Use \`read-hex\` to inspect it in chunks (it pages, so it works even on multi-GB images) ` +
    `and \`write-hex\` to patch bytes at an offset.`
  )
}
