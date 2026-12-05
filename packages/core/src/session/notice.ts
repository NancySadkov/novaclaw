export * as SessionNotice from "./notice"

export const NOTICE_PREFIX = "msg_stall_"

export const isNotice = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(NOTICE_PREFIX)

export const OUTAGE_PREFIX = "msg_outage_"

export const isOutage = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(OUTAGE_PREFIX)

export const FELT_PREFIX = "msg_felt_"

export const FELT_TOOL = "feel"

export const VISCERAL_PART_PREFIX = "visceral-"

export const VISCERAL_THOUGHT_PREFIX = `${VISCERAL_PART_PREFIX}thought-`

export const isVisceralPart = (partID: string | undefined): boolean =>
  typeof partID === "string" && partID.startsWith(VISCERAL_PART_PREFIX)

export const FELT_PART_PREFIX = "felt-"

export const MUTED_PART_PREFIX = "muted-"

export const isMutedPart = (partID: string | undefined): boolean =>
  typeof partID === "string" && partID.startsWith(MUTED_PART_PREFIX)

export const isAsidePart = (part: { readonly type: string; readonly id?: string }): boolean =>
  part.type === "reasoning" &&
  typeof part.id === "string" &&
  (part.id.startsWith(VISCERAL_PART_PREFIX) || part.id.startsWith(FELT_PART_PREFIX))

export const isVisceralThoughtRecord = (partID: string | undefined): boolean =>
  typeof partID === "string" && partID.startsWith(VISCERAL_THOUGHT_PREFIX)

export const isFelt = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(FELT_PREFIX)

export const reachesModel = (message: { readonly type: string; readonly id?: string }): boolean =>
  !(message.type === "synthetic" && isOutage(message.id))

export const VISCERAL_TOOL = "visceral"

export const VISCERAL_CALL_PREFIX = `${VISCERAL_TOOL}_`

export const visceralCallID = (name: string, unique: string): string => `${VISCERAL_CALL_PREFIX}${name}-${unique}`

export const visceralOfCall = (callID: string | undefined): string | undefined =>
  callID === undefined ? undefined : /^visceral_([a-z_]+)-/.exec(callID)?.[1]

export const visceralNamesIn = (written: string): string[] =>
  [...written.matchAll(/(?<![\p{L}\p{N}_~])~([a-z_]+)(?=[\s(~])/gu)].map((match) => match[1]!)
