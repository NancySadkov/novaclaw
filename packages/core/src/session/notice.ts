export * as SessionNotice from "./notice"

export const NOTICE_PREFIX = "msg_stall_"

export const isNotice = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(NOTICE_PREFIX)

export const OUTAGE_PREFIX = "msg_outage_"

export const isOutage = (messageID: string | undefined): boolean =>
  typeof messageID === "string" && messageID.startsWith(OUTAGE_PREFIX)

export const reachesModel = (message: { readonly type: string; readonly id?: string }): boolean =>
  !(message.type === "synthetic" && isOutage(message.id))
