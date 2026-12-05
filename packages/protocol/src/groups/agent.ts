import { Agent } from "@novaclaw/schema/agent"
import { Session } from "@novaclaw/schema/session"
import { SessionMessage } from "@novaclaw/schema/session-message"
import { InvalidRequestError } from "../errors"
import { Location } from "@novaclaw/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { LocationQuery, locationQueryOpenApi } from "./location"

export const DiaryFile = Schema.Struct({
  format: Schema.String,
  pages: Schema.Array(
    Schema.Struct({
      day: Schema.String,
      text: Schema.String,
    }),
  ),
})

export const AgentGroup = HttpApiGroup.make("server.agent")
  .add(
    HttpApiEndpoint.post("agent.reply", "/api/agent/owner/reply", {
      query: LocationQuery,
      payload: Schema.Struct({
        sessionID: Session.ID,
        messageID: SessionMessage.ID,
        replyID: SessionMessage.ID,
        text: Schema.String,
      }),
      success: Location.response(Schema.Struct({ sessionID: Session.ID })),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({ identifier: "v2.agent.reply", summary: "Reply to an officer from your transcript" }),
    ),
  )
  .add(
    HttpApiEndpoint.get("agent.list", "/api/agent", {
      query: LocationQuery,
      success: Location.response(Schema.Array(Agent.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.list",
          summary: "List agents",
          description: "Retrieve currently registered agents.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.teamChat", "/api/agent/:agentID/team-chat", {
      params: { agentID: Agent.ID },
      query: Schema.Struct({
        ...LocationQuery.fields,
        limit: Schema.optional(
          Schema.NumberFromString.check(
            Schema.isInt(),
            Schema.isGreaterThanOrEqualTo(1),
            Schema.isLessThanOrEqualTo(100),
          ),
        ),
        before: Schema.optional(Schema.String),
        after: Schema.optional(Schema.String),
      }),
      success: Location.response(Agent.TeamChatPage),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.teamChat",
          summary: "Read an officer team's colleague chat",
          description:
            "Lists durable colleague-tool messages exchanged inside one officer's reporting tree, including messages between subordinates. Pages are bounded; use before to load older messages and after to follow the live tail.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.chat", "/api/agent/:agentID/chat", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(Agent.Chat),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.chat",
          summary: "A colleague's own chat",
          description:
            "Resolve the one live root chat belonging to this colleague, or 404 when it has never had one. " +
            "This is the agent-addressed form of the question every per-colleague surface needs — the " +
            "working dot, the badge, the transcript to open — answered from the database rather than " +
            "derived from a page of a session list. `directory` is where the chat actually runs, which " +
            "is not necessarily the colleague's configured folder.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.chats", "/api/agent/:agentID/chats", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(Schema.Array(Agent.ChatSummary)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.chats",
          summary: "Every chat a colleague has",
          description:
            "All root chats belonging to this colleague, newest first, INCLUDING archived ones — the set " +
            '"Clear chat" must act on, since the transcript a user is reading is often a filed one. ' +
            "Sub-agent threads are not roots and are not included. An empty array means this colleague " +
            "has never had a chat.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.diary.export", "/api/agent/:agentID/diary", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(DiaryFile),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.diary.export",
          summary: "A colleague's whole diary",
          description:
            "Every page of this colleague's diary, oldest day first: one page per day, each line written with ~remember~ " +
            "or by compaction and kept with its time of day, as one json document that agent.diary.import takes back. The " +
            "diary belongs to the colleague, not to a chat: it outlasts Clear chat and compaction, and goes only when the " +
            "colleague is retired or it is erased.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.put("agent.diary.import", "/api/agent/:agentID/diary", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      payload: DiaryFile,
      success: Location.response(Schema.Struct({ imported: Schema.Int, skipped: Schema.Int })),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.diary.import",
          summary: "Replace a colleague's diary",
          description:
            "Replaces this colleague's whole diary with the pages of an exported file. A page that is not a real date, is " +
            "empty, is longer than the colleague's page length, or repeats a day is skipped and counted.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.delete("agent.diary.erase", "/api/agent/:agentID/diary", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(Schema.Struct({ erased: Schema.Int })),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.diary.erase",
          summary: "Erase a colleague's whole diary",
          description: "Permanently erases every page of this colleague's diary and answers how many pages there were. It cannot be undone.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.avatar.get", "/api/agent/:agentID/avatar", {
      params: { agentID: Agent.ID },
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.agent.avatar.get",
        summary: "Read an agent portrait",
        description:
          "Read the instance-owned portrait bytes for one agent. An agent without an uploaded portrait " +
          "receives the deterministic server-owned placeholder.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.put("agent.avatar.upload", "/api/agent/:agentID/avatar", {
      params: { agentID: Agent.ID },
      payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      success: Schema.Struct({ hash: Schema.String, mime: Schema.String }),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.agent.avatar.upload",
        summary: "Upload an agent portrait",
        description:
          "Replace one agent's instance-owned portrait with bounded PNG, JPEG, GIF or WebP bytes. " +
          "The request must be authenticated and the bytes are stored under the instance data directory.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("agent.avatar.delete", "/api/agent/:agentID/avatar", {
      params: { agentID: Agent.ID },
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.agent.avatar.delete",
        summary: "Delete an agent portrait",
        description: "Delete one agent's uploaded portrait and restore its server-owned placeholder or glyph.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("agent.usageMany", "/api/agent/usage", {
      payload: Schema.Struct({ agentIDs: Schema.Array(Agent.ID) }),
      query: LocationQuery,
      success: Location.response(Schema.Record(Schema.String, Schema.Array(Agent.UsageMinute))),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.usageMany",
          summary: "Agents' per-minute output",
          description:
            "Tokens generated by the requested agents, bucketed by minute for the last 24 hours. " +
            "One response carries every requested agent; missing usage is an empty series.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.usage", "/api/agent/:agentID/usage", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(Schema.Array(Agent.UsageMinute)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.usage",
          summary: "An agent's per-minute output",
          description:
            "Tokens this agent GENERATED (output + reasoning), bucketed by minute, newest first, for " +
            "the last 24 hours. Sparse on purpose: a minute in which the agent produced nothing has " +
            "no row at all, so an absent minute means nothing happened rather than 'measured, and it " +
            "was zero'. A sub-agent's output is attributed to the agent that owns it.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.delete("agent.remove", "/api/agent/:agentID", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.remove",
          summary: "Remove agent",
          description:
            "Delete a config-defined agent from the instance agent store, and clear `default_agent` when it pointed at that agent. Takes effect fully on the next serve boot. Nova and the instance operator cannot be removed and return 400.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.coordination", "/api/agent/:agentID/coordination", {
      params: { agentID: Agent.ID },
      query: LocationQuery,
      success: Location.response(Schema.Array(Agent.CoordinationEntry)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.agent.coordination",
          summary: "An officer team's coordination tasks",
          description:
            "The officer, its superior, its peers and its direct reports, each with the coordination " +
            "task it declared. Keyed on the AGENT, so a task survives a Clear chat and is re-read into " +
            "the prompt after every compaction.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "agents",
      description: "The colleagues this instance can run a session as: the roster, each one's work, and removal.",
    }),
  )
