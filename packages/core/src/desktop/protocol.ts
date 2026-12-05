export * as DesktopProtocol from "./protocol"

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface WindowInfo {
  readonly handle: string
  readonly pid: number
  readonly executable: string
  readonly commandLine: string
  readonly cwd: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly minimized: boolean
  readonly covered: boolean
  readonly foreground: boolean
}

export type Button = "left" | "middle" | "right"
export type ScrollDirection = "up" | "down" | "left" | "right"

export type Input =
  | { readonly kind: "move"; readonly x: number; readonly y: number }
  | {
      readonly kind: "click"
      readonly x?: number
      readonly y?: number
      readonly button: Button
      readonly count: 1 | 2
      readonly accessibility?: boolean
    }
  | { readonly kind: "invoke"; readonly name: string }
  | { readonly kind: "type"; readonly text: string; readonly submit?: boolean }
  | { readonly kind: "key"; readonly keys: string }
  | { readonly kind: "scroll"; readonly direction: ScrollDirection; readonly amount: number }
  | { readonly kind: "close" }

export interface Capture {
  readonly width: number
  readonly height: number
  readonly flashed: boolean
  readonly flashMs: number
  readonly png: string
}

export interface Ops {
  readonly screen: { readonly request: {}; readonly reply: Rect }
  readonly windows: { readonly request: {}; readonly reply: ReadonlyArray<WindowInfo> }
  readonly inspect: { readonly request: { readonly handle: string }; readonly reply: WindowInfo }
  readonly at: { readonly request: { readonly x: number; readonly y: number }; readonly reply: { readonly handle: string } }
  readonly capture: { readonly request: { readonly handle?: string; readonly region?: Rect }; readonly reply: Capture }
  readonly input: { readonly request: { readonly handle: string; readonly input: Input }; readonly reply: string }
  readonly read_text: { readonly request: { readonly handle: string }; readonly reply: string }
  readonly elements: { readonly request: { readonly handle: string; readonly match?: string }; readonly reply: string }
  readonly assist: { readonly request: { readonly handle: string }; readonly reply: string }
  readonly unassist: { readonly request: { readonly handle: string }; readonly reply: string }
}

export type Op = keyof Ops
export type RequestOf<K extends Op> = { readonly op: K } & Ops[K]["request"]
export type Request = { [K in Op]: RequestOf<K> }[Op]
export type ReplyOf<K extends Op> = Ops[K]["reply"]

export type Platform = "windows" | "x11"

export interface Host {
  readonly platform: Platform
  readonly perform: <K extends Op>(request: RequestOf<K>) => Promise<ReplyOf<K>>
}

const OPS: ReadonlyArray<Op> = ["screen", "windows", "inspect", "at", "capture", "input", "read_text", "elements", "assist", "unassist"]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

export const parseRequest = (value: unknown): Request | undefined =>
  isRecord(value) && typeof value["op"] === "string" && (OPS as readonly string[]).includes(value["op"])
    ? (value as unknown as Request)
    : undefined

export const isRect = (value: unknown): value is Rect =>
  isRecord(value) && finite(value["x"]) && finite(value["y"]) && finite(value["width"]) && finite(value["height"])

export const isWindowInfo = (value: unknown): value is WindowInfo =>
  isRecord(value) &&
  typeof value["handle"] === "string" &&
  /^[0-9a-fx]+$/i.test(value["handle"]) &&
  finite(value["pid"]) &&
  typeof value["executable"] === "string" &&
  typeof value["commandLine"] === "string" &&
  typeof value["cwd"] === "string" &&
  typeof value["title"] === "string" &&
  isRect(value) &&
  typeof value["minimized"] === "boolean" &&
  typeof value["covered"] === "boolean" &&
  typeof value["foreground"] === "boolean"

export const checkReply = <K extends Op>(op: K, value: unknown): ReplyOf<K> => {
  const fail = (): never => {
    throw new Error(`the desktop answered ${op} with something malformed`)
  }
  switch (op) {
    case "screen":
      return (isRect(value) ? value : fail()) as ReplyOf<K>
    case "windows":
      return (Array.isArray(value) && value.every(isWindowInfo) ? value : fail()) as ReplyOf<K>
    case "inspect":
      return (isWindowInfo(value) ? value : fail()) as ReplyOf<K>
    case "at":
      return (isRecord(value) && typeof value["handle"] === "string" ? value : fail()) as ReplyOf<K>
    case "capture":
      return (isRecord(value) &&
      finite(value["width"]) &&
      finite(value["height"]) &&
      typeof value["flashed"] === "boolean" &&
      finite(value["flashMs"]) &&
      typeof value["png"] === "string"
        ? value
        : fail()) as ReplyOf<K>
    default:
      return (typeof value === "string" ? value : fail()) as ReplyOf<K>
  }
}
