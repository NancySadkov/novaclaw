import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const activity = readFileSync(new URL("./session-activity-indicators.tsx", import.meta.url), "utf8")
const composer = readFileSync(new URL("../prompt-input.tsx", import.meta.url), "utf8")
const teamChat = readFileSync(new URL("../team-chat-button.tsx", import.meta.url), "utf8")
const teamChatScreen = readFileSync(new URL("../team-chat-screen.tsx", import.meta.url), "utf8")
const shellDialog = readFileSync(new URL("../shell-list-dialog.tsx", import.meta.url), "utf8")

test("the shell activity shortcut renders only for a non-empty list", () => {
  expect(activity).toContain("<Show when={shells().length > 0}>")
})

test("the shell shortcut opens its list dialog from the authoritative live store", () => {
  expect(activity).toContain("client.v2.session.bash.list")
  expect(activity.match(/dialog\.showScoped/g)).toHaveLength(1)
})

test("the polled shell list is handed to <For> as reference-stable rows", () => {
  expect(activity).toContain("stableRows<{ id: string; sessionID: string; command: string; startedAt: number }>")
  expect(activity).toContain(
    "fields: (job) => ({ command: job.command, sessionID: job.sessionID, startedAt: job.startedAt })",
  )
})

test("a shell stop requires a reason and addresses the job id, not the tool call", () => {
  expect(activity).toContain("stopSessionCommand(current.http, job.sessionID, sdk().directory, job.id, reason)")
  expect(shellDialog).toContain('language.t("session.activity.shells.stopReason")')
  expect(shellDialog).toContain("disabled={!reason().trim() || saving()}")
  expect(shellDialog).toContain("await props.onStop(job, why)")
})

test("the shell activity dialog shows elapsed time since launch", () => {
  expect(shellDialog).toContain("RunningFor")
})

test("the shell activity dialog is fed a live accessor so finished work drops out", () => {
  expect(activity).toContain("shells={shells()}")
})

test("activity shortcuts sit after the context gauge", () => {
  const controls = composer.indexOf("<ComposerControlsRow")
  const activityIndicators = composer.indexOf("<SessionActivityIndicators")
  const contextGauge = composer.lastIndexOf("<SessionContextUsage")
  const teamChatButton = composer.indexOf("<TeamChatButton")
  expect(controls).toBeGreaterThan(-1)
  expect(teamChatButton).toBeGreaterThan(contextGauge)
  expect(activityIndicators).toBeGreaterThan(teamChatButton)
  expect(activityIndicators).toBeGreaterThan(controls)
  expect(activityIndicators).toBeGreaterThan(contextGauge)
})

test("Team Chat is officer-only and reads the live durable team projection", () => {
  expect(teamChat).toContain("if (!info?.agent || info.parentID) return")
  expect(teamChat).toContain('AgentV2.kindOf(match.config) !== "agent"')
  expect(teamChat, "Team Chat reads the retired chat flag instead of the officer's kind").not.toContain('["shortChat"]')
  expect(teamChat).toContain('data-action="team-chat"')
  expect(teamChatScreen).toContain("client.v2.agent.teamChat")
  expect(teamChatScreen).toContain("refetchInterval: 2_000")
  expect(teamChatScreen).toContain("<AgentPortrait")
  expect(teamChatScreen).toContain('limit: "50", before')
  expect(teamChatScreen).toContain("after: latestCursor()")
  expect(teamChatScreen).toContain("setOlderFailed(true)")
  expect(teamChatScreen).toContain("tailQuery.isError && messages().length > 0")
  expect(teamChatScreen).toContain("captureTeamChatScrollAnchor(scroller)")
  expect(teamChatScreen).toContain("restoreTeamChatScrollAnchor(scroller, anchor)")
  const tailEffect = teamChatScreen.slice(teamChatScreen.indexOf("const page = tailQuery.data"))
  expect(tailEffect.indexOf("setLatestCursor(page.cursor.latest)")).toBeLessThan(
    tailEffect.indexOf("page.data.length === 0"),
  )
})

test("Team Chat is a full-window route, not a modal sheet", () => {
  expect(teamChat).not.toContain("useDialog")
  expect(teamChat).not.toContain("showScoped")
  expect(teamChat).toContain("navigate(`/officers/${encodeURIComponent(current.id)}/team?returnTo=")
  expect(teamChatScreen).toContain("flex h-full w-full min-w-0 max-w-full flex-col overflow-hidden")
  expect(teamChatScreen).not.toContain("h-[min(82dvh,42rem)]")
  expect(teamChatScreen).not.toContain("<Dialog")
})
