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

export const isVisceralThoughtRecord = (partID: string | undefined): boolean =>
  typeof partID === "string" && partID.startsWith(VISCERAL_THOUGHT_PREFIX)

export const isFelt = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(FELT_PREFIX)

export const reachesModel = (message: { readonly type: string; readonly id?: string }): boolean =>
  !(message.type === "synthetic" && isOutage(message.id))
