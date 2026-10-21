export * as RedditDriver from "./reddit"

import { Deferred, Duration, Effect, Queue, Stream } from "effect"
import { Log } from "@novaclaw/schema/log"
import { Messenger } from "@novaclaw/schema/messenger"
import type {
  ChatSnapshot,
  Connection,
  ConnectContext,
  Driver,
  HistoryEntry,
  InboundEvent,
  LoginPending,
  LoginSupport,
  ModerationAct,
  OutboundMessage,
} from "../driver"
import { ChallengeError, ConnectError, LoginCodeError, ModerationError, SendError } from "../driver"
import { makeBoundedInboundQueue } from "./inbound-queue"
import type { LoopbackFactory } from "../oauth-loopback"
import { InstallationVersion } from "../../installation/version"


const WWW = "https://www.reddit.com"
const OAUTH = "https://oauth.reddit.com"

export const LOOPBACK_PORT = 8080
export const REDIRECT_URI = `http://127.0.0.1:${LOOPBACK_PORT}`

export const SCOPES = "identity read submit privatemessages modposts modcontributors modmail modlog edit"

const CAPS: Messenger.Capabilities = {
  listChats: "full", // the subreddit + its live posts
  files: { up: false, down: false },
  edits: false,
  threads: true,
  moderation: { delete: true, ban: true, kick: false, mute: true, pin: true, approve: true, lock: true },
  format: "markdown",
  maxChars: 10_000,
}

interface Thing {
  readonly kind: string
  readonly data: Record<string, unknown>
}

export interface RedditConfig {
  readonly subreddit: string
  readonly clientId: string
  readonly username: string
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface StoredCredential {
  readonly refreshToken: string
}


export const userAgent = (username: string, version: string): string =>
  `novaclaw:app.novaclaw.messenger:v${version} (by /u/${username.replace(/^\/?u\//, "")})`

export const normalizeSubreddit = (raw: string): string =>
  raw
    .trim()
    .replace(/^https?:\/\/(www\.)?reddit\.com/i, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/^r\//i, "")

export const subredditChatID = (subreddit: string): string => `r/${subreddit}`

export const modqueueChatID = (subreddit: string): string => `r/${subreddit}/modqueue`

export const isModqueueChat = (chatID: string): boolean => chatID.endsWith("/modqueue")

export const queueReason = (data: Record<string, unknown>): string => {
  const reports = typeof data["num_reports"] === "number" ? data["num_reports"] : 0
  const bannedBy = data["banned_by"]
  const parts: string[] = []
  if (reports > 0) parts.push(`${reports} report${reports === 1 ? "" : "s"}`)
  if (bannedBy === true) parts.push("caught by the spam filter")
  else if (typeof bannedBy === "string" && bannedBy.length > 0) parts.push(`removed by ${bannedBy}`)
  const userReports = Array.isArray(data["user_reports"]) ? data["user_reports"] : []
  const reasons = userReports
    .map((entry) => (Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : undefined))
    .filter((reason): reason is string => reason !== undefined)
  if (reasons.length > 0) parts.push(`reported as: ${reasons.slice(0, 3).join(", ")}`)
  return parts.length === 0 ? "awaiting review" : parts.join(" · ")
}

export const isPostChat = (chatID: string): boolean => chatID.startsWith("t3_")

export const bareID = (fullname: string): string =>
  fullname.includes("_") ? fullname.slice(fullname.indexOf("_") + 1) : fullname

export const parseRateLimit = (body: unknown): { readonly retryAfterMs: number } | undefined => {
  const errors = (body as { json?: { errors?: unknown } })?.json?.errors
  if (!Array.isArray(errors)) return undefined
  for (const entry of errors) {
    if (!Array.isArray(entry) || entry[0] !== "RATELIMIT") continue
    const message = typeof entry[1] === "string" ? entry[1] : ""
    const match = /([0-9]{1,3})\s+(millisecond|second|minute)s?/i.exec(message)
    if (match === undefined || match === null) return { retryAfterMs: 60_000 }
    const amount = Number(match[1])
    const unit = match[2]!.toLowerCase()
    return { retryAfterMs: unit === "millisecond" ? amount : unit === "second" ? amount * 1000 : amount * 60_000 }
  }
  return undefined
}

export const parseApiError = (body: unknown): string | undefined => {
  const errors = (body as { json?: { errors?: unknown } })?.json?.errors
  if (!Array.isArray(errors) || errors.length === 0) return undefined
  const first = errors[0]
  if (!Array.isArray(first)) return typeof first === "string" ? first : "Reddit refused the request"
  return [first[0], first[1]].filter((part): part is string => typeof part === "string").join(": ")
}

export const moderationRequest = (
  subreddit: string,
  chatID: string,
  act: ModerationAct,
): { readonly path: string; readonly form: Record<string, string> } | { readonly refusal: string } => {
  switch (act.act) {
    case "delete":
      return { path: "/api/remove", form: { id: act.messageID, spam: "false" } }
    case "approve":
      return { path: "/api/approve", form: { id: act.messageID } }
    case "ban":
      if (act.purgeSeconds !== undefined)
        return {
          refusal:
            "Reddit can't remove a user's past posts as part of a ban — ban them, then remove the items (they're in the queue).",
        }
      return {
        path: `/r/${subreddit}/api/friend`,
        form: {
          type: "banned",
          name: act.userID,
          api_type: "json",
          ...(act.durationDays === undefined
            ? {}
            : { duration: String(Math.max(1, Math.min(999, Math.round(act.durationDays)))) }),
        },
      }
    case "mute":
      return { path: `/r/${subreddit}/api/friend`, form: { type: "muted", name: act.userID, api_type: "json" } }
    case "pin":
      return isPostChat(act.messageID)
        ? { path: "/api/set_subreddit_sticky", form: { id: act.messageID, state: "true", num: "1", api_type: "json" } }
        : { path: "/api/distinguish", form: { id: act.messageID, how: "yes", sticky: "true", api_type: "json" } }
    case "lock":
      return isPostChat(chatID)
        ? { path: "/api/lock", form: { id: chatID } }
        : { refusal: "Only a post can be locked — name the post's chat, not the subreddit." }
    case "kick":
      return { refusal: "Reddit has no kick — ban the user instead (a ban can be temporary)." }
  }
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined)

export const postInbound = (
  subreddit: string,
  data: Record<string, unknown>,
  selfName: string | undefined,
): InboundEvent | undefined => {
  const name = str(data["name"]) ?? (str(data["id"]) === undefined ? undefined : `t3_${str(data["id"])}`)
  const author = str(data["author"])
  if (name === undefined || author === undefined) return undefined
  const title = str(data["title"]) ?? "(untitled)"
  const body = str(data["selftext"]) ?? ""
  const link = str(data["url"])
  const text = [title, body.length > 0 ? body : undefined, body.length === 0 && link ? link : undefined]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join("\n\n")
  return {
    kind: "message",
    chat: { chatID: name, kind: "thread", title, parentID: subredditChatID(subreddit), proposedAccess: "public" },
    messageID: name,
    sender: {
      id: author,
      name: author,
      isSelf: selfName !== undefined && author.toLowerCase() === selfName.toLowerCase(),
    },
    text,
    at: (num(data["created_utc"]) ?? Date.now() / 1000) * 1000,
  }
}

export const modqueueInbound = (
  subreddit: string,
  data: Record<string, unknown>,
  selfName: string | undefined,
): InboundEvent | undefined => {
  const name = str(data["name"])
  const author = str(data["author"])
  if (name === undefined || author === undefined) return undefined
  const isPost = name.startsWith("t3_")
  const body = isPost
    ? [str(data["title"]), str(data["selftext"])]
        .filter((part): part is string => part !== undefined && part.length > 0)
        .join("\n\n")
    : (str(data["body"]) ?? "")
  const where = str(data["link_title"])
  return {
    kind: "message",
    chat: {
      chatID: modqueueChatID(subreddit),
      kind: "mailbox",
      title: `r/${subreddit} moderation queue`,
      parentID: subredditChatID(subreddit),
      proposedAccess: "private",
    },
    messageID: name,
    sender: {
      id: author,
      name: author,
      isSelf: selfName !== undefined && author.toLowerCase() === selfName.toLowerCase(),
    },
    text: [
      `[${isPost ? "post" : "comment"} · ${queueReason(data)}]${where !== undefined && !isPost ? ` on "${where}"` : ""}`,
      body,
    ]
      .filter((part) => part.length > 0)
      .join("\n"),
    at: (num(data["created_utc"]) ?? Date.now() / 1000) * 1000,
  }
}

export const commentInbound = (
  subreddit: string,
  data: Record<string, unknown>,
  selfName: string | undefined,
): InboundEvent | undefined => {
  const name = str(data["name"]) ?? (str(data["id"]) === undefined ? undefined : `t1_${str(data["id"])}`)
  const author = str(data["author"])
  const linkID = str(data["link_id"])
  if (name === undefined || author === undefined || linkID === undefined) return undefined
  const parent = str(data["parent_id"])
  return {
    kind: "message",
    chat: {
      chatID: linkID,
      kind: "thread",
      title: str(data["link_title"]) ?? linkID,
      parentID: subredditChatID(subreddit),
      proposedAccess: "public",
    },
    messageID: name,
    sender: {
      id: author,
      name: author,
      isSelf: selfName !== undefined && author.toLowerCase() === selfName.toLowerCase(),
    },
    text: str(data["body"]) ?? "",
    ...(parent === undefined ? {} : { replyTo: parent }),
    at: (num(data["created_utc"]) ?? Date.now() / 1000) * 1000,
  }
}

export interface ListingCursor {
  readonly before?: string
  readonly seen: readonly string[]
}
const SEEN_CAPACITY = 301

export const advanceCursor = (
  cursor: ListingCursor,
  fullnames: readonly string[],
): { readonly cursor: ListingCursor; readonly fresh: readonly string[] } => {
  const seen = new Set(cursor.seen)
  const fresh = fullnames.filter((name) => !seen.has(name))
  if (fresh.length === 0) return { cursor: { seen: cursor.seen }, fresh: [] }
  const merged = [...cursor.seen, ...fresh.slice(0, SEEN_CAPACITY)].slice(-SEEN_CAPACITY)
  return { cursor: { before: fullnames[0], seen: merged }, fresh }
}

export const readCursor = (
  value: unknown,
): { posts: ListingCursor; comments: ListingCursor; modqueue: ListingCursor } => {
  const raw = (value ?? {}) as Record<string, unknown>
  const one = (key: string): ListingCursor => {
    const entry = (raw[key] ?? {}) as Record<string, unknown>
    const seen = Array.isArray(entry["seen"])
      ? entry["seen"].filter((item): item is string => typeof item === "string")
      : []
    const before = str(entry["before"])
    return before === undefined ? { seen } : { before, seen }
  }
  return { posts: one("posts"), comments: one("comments"), modqueue: one("modqueue") }
}


export interface RedditOptions {
  readonly pollIntervalMs?: number
  readonly version?: string
}

const parseConfig = (account: Messenger.AccountInfo): Effect.Effect<RedditConfig, ConnectError> =>
  Effect.gen(function* () {
    const subreddit = normalizeSubreddit(account.settings["subreddit"] ?? "")
    const clientId = (account.settings["clientId"] ?? "").trim()
    const username = (account.settings["username"] ?? "").trim()
    if (subreddit.length === 0)
      return yield* Effect.fail(
        new ConnectError({ reason: "Which subreddit? Fill in the subreddit for this account in Settings." }),
      )
    if (clientId.length === 0)
      return yield* Effect.fail(
        new ConnectError({
          reason:
            "Reddit needs your own app's client ID (Officer Settings → Messengers). Reddit's rate limit is per client ID, so each instance uses its own.",
        }),
      )
    if (username.length === 0)
      return yield* Effect.fail(
        new ConnectError({
          reason: "Reddit requires the bot account's username as contact info in every request. Add it in Settings.",
        }),
      )
    return { subreddit, clientId, username }
  })

export const make = (
  fetchImpl: FetchLike,
  loopbackFactory: LoopbackFactory,
  openBrowser: (url: string) => Effect.Effect<void>,
  options?: RedditOptions,
): Driver => {
  const pollIntervalMs = options?.pollIntervalMs ?? 20_000
  const version = options?.version ?? InstallationVersion

  const basic = (clientId: string) => `Basic ${btoa(`${clientId}:`)}`

  const tokenCall = (config: RedditConfig, form: Record<string, string>) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchImpl(`${WWW}/api/v1/access_token`, {
          method: "POST",
          signal,
          headers: {
            Authorization: basic(config.clientId),
            "content-type": "application/x-www-form-urlencoded",
            "User-Agent": userAgent(config.username, version),
          },
          body: new URLSearchParams(form).toString(),
        })
        return { status: response.status, body: (await response.json().catch(() => undefined)) as unknown }
      },
      catch: (error) => new ConnectError({ reason: `Could not reach Reddit: ${String(error)}` }),
    })

  const login: LoginSupport = {
    begin: ({ account }) =>
      Effect.gen(function* () {
        const config = yield* parseConfig(account)
        const state = crypto.randomUUID()
        const loopback = yield* loopbackFactory({
          expectedState: state,
          provider: "Reddit",
          port: LOOPBACK_PORT,
          redirectUri: REDIRECT_URI,
        })
        const url =
          `${WWW}/api/v1/authorize?` +
          new URLSearchParams({
            client_id: config.clientId,
            response_type: "code",
            state,
            redirect_uri: loopback.redirectUri,
            duration: "permanent",
            scope: SCOPES,
          }).toString()
        yield* openBrowser(url)

        const result = yield* Deferred.make<StoredCredential, LoginCodeError | ChallengeError>()
        yield* Effect.forkScoped(
          Effect.tryPromise({
            try: () => loopback.waitForCode,
            catch: (error) =>
              new LoginCodeError({ reason: `Reddit sign-in didn't complete: ${String(error)}`, retryable: false }),
          }).pipe(
            Effect.flatMap((code) =>
              tokenCall(config, { grant_type: "authorization_code", code, redirect_uri: loopback.redirectUri }).pipe(
                Effect.mapError((error) => new ChallengeError({ message: error.reason })),
                Effect.flatMap((response) => {
                  const refresh = str((response.body as Record<string, unknown> | undefined)?.["refresh_token"])
                  if (refresh === undefined)
                    return Effect.fail(
                      new ChallengeError({
                        message: `Reddit did not return a lasting sign-in (${str((response.body as Record<string, unknown> | undefined)?.["error"]) ?? `HTTP ${response.status}`}). Check that the app is an "installed app" and that the redirect URI matches.`,
                      }),
                    )
                  return Effect.succeed({ refreshToken: refresh } satisfies StoredCredential)
                }),
              ),
            ),
            Effect.matchCauseEffect({
              onFailure: (cause) => Deferred.failCause(result, cause),
              onSuccess: (stored) => Deferred.succeed(result, stored),
            }),
          ),
        )

        const complete: LoginPending["complete"] = () =>
          Effect.gen(function* () {
            if (!(yield* Deferred.isDone(result)))
              return yield* Effect.fail(
                new LoginCodeError({
                  reason: "Still waiting for you to approve NovaClaw in your browser…",
                  retryable: true,
                }),
              )
            return { session: JSON.stringify(yield* Deferred.await(result)) }
          })

        return {
          instructions: `A browser window is opening for Reddit — sign in as the moderator account and press Allow. If it didn't open, paste this link:\n${url}`,
          complete,
        } satisfies LoginPending
      }),
  }

  const connect = (ctx: ConnectContext) =>
    Effect.gen(function* () {
      const config = yield* parseConfig(ctx.account)
      const stored = ((): StoredCredential | undefined => {
        if (ctx.secret === undefined || ctx.secret.length === 0) return undefined
        try {
          const parsed = JSON.parse(ctx.secret) as StoredCredential
          return typeof parsed?.refreshToken === "string" ? parsed : undefined
        } catch {
          return undefined
        }
      })()
      if (stored === undefined)
        return yield* Effect.fail(
          new ConnectError({
            reason: "This Reddit account isn't signed in yet — use Log in in Officer Settings → Messengers.",
          }),
        )

      let accessToken: string | undefined
      let expiresAt = 0

      const token = Effect.gen(function* () {
        if (accessToken !== undefined && Date.now() < expiresAt - 60_000) return accessToken
        const response = yield* tokenCall(config, { grant_type: "refresh_token", refresh_token: stored.refreshToken })
        const body = response.body as Record<string, unknown> | undefined
        const fresh = str(body?.["access_token"])
        if (fresh === undefined) {
          const reason = str(body?.["error"]) ?? `HTTP ${response.status}`
          return yield* Effect.fail(
            reason === "invalid_grant"
              ? new ChallengeError({
                  message:
                    "Reddit no longer accepts this sign-in (access was revoked). Log in again in Officer Settings → Messengers.",
                })
              : new ConnectError({ reason: `Reddit refused the token refresh (${reason}).` }),
          )
        }
        accessToken = fresh
        expiresAt = Date.now() + (num(body?.["expires_in"]) ?? 3600) * 1000
        return fresh
      })

      const apiToken = token.pipe(
        Effect.mapError((error) =>
          error._tag === "MessengerDriver.ChallengeError" ? new ConnectError({ reason: error.message }) : error,
        ),
      )

      const api = (path: string, init?: { method?: string; form?: Record<string, string> }) =>
        Effect.gen(function* () {
          const bearer = yield* apiToken
          const url = `${OAUTH}${path}${path.includes("?") ? "&" : "?"}raw_json=1`
          return yield* Effect.tryPromise({
            try: async (signal) => {
              const response = await fetchImpl(url, {
                method: init?.method ?? "GET",
                signal,
                headers: {
                  Authorization: `bearer ${bearer}`,
                  "User-Agent": userAgent(config.username, version),
                  ...(init?.form === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
                },
                ...(init?.form === undefined ? {} : { body: new URLSearchParams(init.form).toString() }),
              })
              return { status: response.status, body: (await response.json().catch(() => undefined)) as unknown }
            },
            catch: (error) => new ConnectError({ reason: `Reddit request failed: ${String(error)}` }),
          })
        })

      yield* token

      const meResponse = yield* api("/api/v1/me")
      if (meResponse.status === 401 || meResponse.status === 403)
        return yield* Effect.fail(
          new ConnectError({ reason: "Reddit rejected this sign-in — log in again in Officer Settings → Messengers." }),
        )
      const selfName = str((meResponse.body as Record<string, unknown> | undefined)?.["name"]) ?? config.username

      const queue = yield* makeBoundedInboundQueue<InboundEvent, ConnectError>()
      let cursors = readCursor(yield* ctx.cursor.get().pipe(Effect.orElseSucceed(() => undefined)))

      const children = (body: unknown): Thing[] => {
        const list = (body as { data?: { children?: unknown } })?.data?.children
        return Array.isArray(list) ? (list.filter((item) => typeof item === "object" && item !== null) as Thing[]) : []
      }

      const pollListing = (
        path: string,
        key: "posts" | "comments" | "modqueue",
        toEvent: (data: Record<string, unknown>) => InboundEvent | undefined,
      ) =>
        Effect.gen(function* () {
          const cursor = cursors[key]
          const held = new Set(cursor.seen)
          const rows: Thing[] = []
          const taken = new Set<string>()
          let after: string | undefined
          for (let page = 0; page < 10; page += 1) {
            const query = new URLSearchParams({
              limit: "100",
              ...(after !== undefined ? { after } : cursor.before === undefined ? {} : { before: cursor.before }),
            })
            const response = yield* api(`${path}?${query.toString()}`)
            if (response.status === 429) return
            if (response.status >= 400)
              return yield* Effect.fail(new ConnectError({ reason: `Reddit ${path} failed (HTTP ${response.status})` }))
            const batch = children(response.body)
            for (const thing of batch) {
              const name = str(thing.data["name"])
              if (name !== undefined && taken.has(name)) continue
              if (name !== undefined) taken.add(name)
              rows.push(thing)
            }
            const met = batch.some((thing) => {
              const name = str(thing.data["name"])
              return name !== undefined && (name === cursor.before || held.has(name))
            })
            if (met || batch.length < 100 || cursor.before === undefined) break
            after = str(batch[batch.length - 1]?.data["name"])
            if (after === undefined) break
            if (page === 9)
              yield* Log.event("messenger.reddit.listing.gap", {
                "messenger.limit": rows.length,
                "messenger.chat": subredditChatID(config.subreddit),
              })
          }
          const names = rows.map((thing) => str(thing.data["name"]) ?? "").filter((name) => name.length > 0)
          const advanced = advanceCursor(cursor, names)
          cursors = { ...cursors, [key]: advanced.cursor }
          const freshSet = new Set(advanced.fresh)
          for (const thing of [...rows].reverse()) {
            const name = str(thing.data["name"])
            if (name === undefined || !freshSet.has(name)) continue
            const event = toEvent(thing.data)
            if (event !== undefined) yield* Queue.offer(queue, event)
          }
          yield* ctx.cursor.set(cursors).pipe(Effect.ignore)
        })

      const pump = Effect.gen(function* () {
        while (true) {
          yield* pollListing(`/r/${config.subreddit}/new`, "posts", (data) =>
            postInbound(config.subreddit, data, selfName),
          )
          yield* pollListing(`/r/${config.subreddit}/comments`, "comments", (data) =>
            commentInbound(config.subreddit, data, selfName),
          )
          yield* pollListing(`/r/${config.subreddit}/about/modqueue`, "modqueue", (data) =>
            modqueueInbound(config.subreddit, data, selfName),
          ).pipe(Effect.catchCause(() => Effect.void))
          yield* Effect.sleep(Duration.millis(pollIntervalMs))
        }
      })
      yield* Effect.forkScoped(
        pump.pipe(
          Effect.catch((error) => Queue.fail(queue, error)),
          Effect.catchCause(() => Queue.shutdown(queue)),
        ),
      )

      const send = (chatID: string, message: OutboundMessage) =>
        Effect.gen(function* () {
          if (message.file !== undefined)
            return yield* Effect.fail(
              new SendError({
                reason: "Reddit comments can't carry file uploads — link to the file instead.",
                retryable: false,
              }),
            )
          const text = message.text ?? ""
          if (text.length === 0) return { messageID: "" }
          const parent = message.replyTo ?? (isPostChat(chatID) ? chatID : undefined)
          if (parent === undefined)
            return yield* Effect.fail(
              new SendError({
                reason:
                  "Reply to a post or a comment (use the chat id of the post) — this driver doesn't submit new posts.",
                retryable: false,
              }),
            )
          const response = yield* api("/api/comment", {
            method: "POST",
            form: { thing_id: parent, text, api_type: "json" },
          }).pipe(Effect.mapError((error) => new SendError({ reason: error.reason, retryable: true })))
          const throttled = parseRateLimit(response.body)
          if (throttled !== undefined)
            return yield* Effect.fail(
              new SendError({
                reason: `Reddit is throttling this account — retry in about ${Math.ceil(throttled.retryAfterMs / 1000)}s.`,
                retryable: true,
              }),
            )
          const failure = parseApiError(response.body)
          if (failure !== undefined)
            return yield* Effect.fail(
              new SendError({ reason: `Reddit refused the comment (${failure})`, retryable: false }),
            )
          if (response.status >= 400)
            return yield* Effect.fail(
              new SendError({
                reason: `Reddit refused the comment (HTTP ${response.status})`,
                retryable: response.status >= 500,
              }),
            )
          const things = (response.body as { json?: { data?: { things?: unknown } } })?.json?.data?.things
          const first = Array.isArray(things) ? (things[0] as Thing | undefined) : undefined
          return { messageID: str(first?.data?.["name"]) ?? "" }
        })

      const listChats = () =>
        Effect.gen(function* () {
          const out: ChatSnapshot[] = [
            {
              chatID: subredditChatID(config.subreddit),
              kind: "channel",
              title: `r/${config.subreddit}`,
              proposedAccess: "public",
            },
            {
              chatID: modqueueChatID(config.subreddit),
              kind: "mailbox",
              title: `r/${config.subreddit} moderation queue (reported + filtered)`,
              parentID: subredditChatID(config.subreddit),
              proposedAccess: "private",
            },
          ]
          const response = yield* api(`/r/${config.subreddit}/new?limit=25`)
          if (response.status >= 400) return out
          for (const thing of children(response.body)) {
            const name = str(thing.data["name"])
            const title = str(thing.data["title"])
            if (name === undefined || title === undefined) continue
            out.push({
              chatID: name,
              kind: "thread",
              title,
              parentID: subredditChatID(config.subreddit),
              proposedAccess: "public",
            })
          }
          return out
        })

      const history = (chatID: string, limit: number) =>
        Effect.gen(function* () {
          const entries: HistoryEntry[] = []
          if (isModqueueChat(chatID)) {
            const response = yield* api(`/r/${config.subreddit}/about/modqueue?limit=${Math.min(100, limit)}`)
            if (response.status === 403)
              return yield* Effect.fail(
                new ConnectError({
                  reason:
                    "Reddit refused the moderation queue — this account needs the `posts` moderator permission on the subreddit.",
                }),
              )
            for (const thing of [...children(response.body)].reverse()) {
              const event = modqueueInbound(config.subreddit, thing.data, selfName)
              if (event?.kind !== "message") continue
              entries.push({
                messageID: event.messageID,
                senderID: event.sender.id,
                senderName: event.sender.name,
                outgoing: event.sender.isSelf,
                ...(event.text === undefined ? {} : { text: event.text }),
                at: event.at,
              })
            }
            return entries
          }
          if (!isPostChat(chatID)) {
            const response = yield* api(`/r/${config.subreddit}/new?limit=${Math.min(100, limit)}`)
            for (const thing of [...children(response.body)].reverse()) {
              const event = postInbound(config.subreddit, thing.data, selfName)
              if (event?.kind !== "message") continue
              entries.push({
                messageID: event.messageID,
                senderID: event.sender.id,
                senderName: event.sender.name,
                outgoing: event.sender.isSelf,
                ...(event.text === undefined ? {} : { text: event.text }),
                at: event.at,
              })
            }
            return entries
          }
          const response = yield* api(
            `/r/${config.subreddit}/comments/${bareID(chatID)}?limit=${Math.min(100, limit)}&sort=old`,
          )
          const listings = Array.isArray(response.body) ? (response.body as unknown[]) : []
          for (const [index, listing] of listings.entries()) {
            for (const thing of children(listing)) {
              const event =
                index === 0
                  ? postInbound(config.subreddit, thing.data, selfName)
                  : commentInbound(config.subreddit, thing.data, selfName)
              if (event?.kind !== "message") continue
              entries.push({
                messageID: event.messageID,
                senderID: event.sender.id,
                senderName: event.sender.name,
                outgoing: event.sender.isSelf,
                ...(event.text === undefined ? {} : { text: event.text }),
                at: event.at,
              })
            }
          }
          return entries.slice(-limit)
        })

      const moderate = (chatID: string, act: ModerationAct) =>
        Effect.gen(function* () {
          const request = moderationRequest(config.subreddit, chatID, act)
          if ("refusal" in request) return yield* Effect.fail(new ModerationError({ reason: request.refusal }))
          const response = yield* api(request.path, { method: "POST", form: request.form }).pipe(
            Effect.mapError((error) => new ModerationError({ reason: error.reason })),
          )
          const failure = parseApiError(response.body)
          if (failure !== undefined)
            return yield* Effect.fail(new ModerationError({ reason: `Reddit refused (${failure})` }))
          if (response.status >= 400)
            return yield* Effect.fail(
              new ModerationError({
                reason:
                  response.status === 403
                    ? "Reddit refused (403) — the bot account needs the matching moderator permission on this subreddit."
                    : `Reddit refused (HTTP ${response.status})`,
              }),
            )
        })

      return { inbound: Stream.fromQueue(queue), send, listChats, history, moderate } satisfies Connection
    })

  return {
    id: "reddit",
    meta: {
      id: "reddit",
      name: "Reddit",
      icon: "bubble-5",
      auth: "login",
      loginStyle: "browser",
      settings: [
        {
          type: "text",
          key: "subreddit",
          message: "Which subreddit does this account moderate?",
          placeholder: "r/novaclaw",
        },
        {
          type: "text",
          key: "username",
          message: "The Reddit account NovaClaw will act as",
          placeholder: "novaclaw-bot",
        },
        {
          type: "text",
          key: "clientId",
          message: "Your Reddit app's client ID",
          placeholder: "from reddit.com/prefs/apps",
        },
      ],
      loginPrompts: [],
      setup: {
        url: "https://www.reddit.com/prefs/apps",
        urlLabel: "Open your Reddit app settings",
        steps: [
          "Sign in as the account that will moderate (or a dedicated bot account), then at reddit.com/prefs/apps press 'create another app…'.",
          "Choose 'installed app' (it has no secret to leak) and set the redirect URI to EXACTLY http://127.0.0.1:8080 — Reddit matches it character for character, and NovaClaw catches the redirect on that port locally.",
          "Copy the client ID — the short string just under the app's name, NOT the secret — into the field below, with the bot account's username and the subreddit it moderates.",
          "Make that account a moderator of the subreddit with at least the Posts, Access and Mail permissions, and accept the mod invite from the account itself.",
          "Press Add & log in: a browser opens, you approve NovaClaw as that account, and the sign-in is stored. The rate limit is per app, which is why you use your own client ID rather than a shared one.",
          "Keep the User-Agent honest (NovaClaw sends your username in it — Reddit's rule) and, if Reddit later asks you to register the app for a label, do so; creating the app is enough to start.",
        ],
      },
      capabilities: CAPS,
    },
    capabilities: () => CAPS,
    login,
    connect,
  }
}
