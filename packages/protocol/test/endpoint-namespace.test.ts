import { describe, expect, test } from "bun:test"
import { Context, Option } from "effect"
import { HttpApi, HttpApiMiddleware, OpenApi } from "effect/unstable/httpapi"
import { makeDefaultApi } from "../src/api"
import { InvalidRequestError, SessionNotFoundError } from "../src/errors"


class TestLocationMiddleware extends HttpApiMiddleware.Service<TestLocationMiddleware>()(
  "@novaclaw/protocol/test/LocationMiddleware",
) {}

class TestSessionLocationMiddleware extends HttpApiMiddleware.Service<TestSessionLocationMiddleware>()(
  "@novaclaw/protocol/test/SessionLocationMiddleware",
  { error: [InvalidRequestError, SessionNotFoundError] },
) {}

class TestWorkspaceRoutingMiddleware extends HttpApiMiddleware.Service<TestWorkspaceRoutingMiddleware>()(
  "@novaclaw/protocol/test/WorkspaceRoutingMiddleware",
) {}

const Api = makeDefaultApi({
  locationMiddleware: TestLocationMiddleware,
  sessionLocationMiddleware: TestSessionLocationMiddleware,
  workspaceRoutingMiddleware: TestWorkspaceRoutingMiddleware,
})

type Route = {
  readonly group: string
  readonly name: string
  readonly operationId: string | undefined
  readonly method: string
  readonly path: string
}

function routesOf(api: typeof Api): Route[] {
  const out: Route[] = []
  HttpApi.reflect(api, {
    onGroup() {},
    onEndpoint({ endpoint, group, mergedAnnotations }) {
      out.push({
        group: group.identifier,
        name: endpoint.name,
        operationId: Option.getOrUndefined(Context.getOption(mergedAnnotations, OpenApi.Identifier)),
        method: endpoint.method,
        path: endpoint.path,
      })
    },
  })
  return out
}

const routes = routesOf(Api)

const VERSION_PREFIX = "v2."

function duplicateKeys(items: readonly Route[], key: (route: Route) => string): string[] {
  const seen = new Map<string, string[]>()
  for (const route of items) {
    const bucket = seen.get(key(route))
    if (bucket === undefined) seen.set(key(route), [route.name])
    else bucket.push(route.name)
  }
  return [...seen.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([value, names]) => `${value} <- ${names.sort().join(", ")}`)
    .sort()
}

function prefixOffenders(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)]
  const out: string[] = []
  for (const id of unique) {
    const nested = unique.filter((other) => other.startsWith(`${id}.`)).sort()
    if (nested.length > 0) out.push(`${id} is also the container for ${nested.join(", ")}`)
  }
  return out.sort()
}

const memberKey = (segment: string): string => segment.toLowerCase().replace(/[^a-z0-9]/g, "")

function siblingCollisions(ids: readonly string[]): string[] {
  const tree = new Map<string, Map<string, Set<string>>>()
  for (const id of ids) {
    const parts = id.split(".")
    for (let index = 0; index < parts.length; index++) {
      const parent = parts.slice(0, index).join(".")
      const segment = parts[index]!
      let members = tree.get(parent)
      if (members === undefined) {
        members = new Map<string, Set<string>>()
        tree.set(parent, members)
      }
      let raw = members.get(memberKey(segment))
      if (raw === undefined) {
        raw = new Set<string>()
        members.set(memberKey(segment), raw)
      }
      raw.add(segment)
    }
  }
  const out: string[] = []
  for (const [parent, members] of tree)
    for (const [member, raw] of members)
      if (raw.size > 1) out.push(`${parent === "" ? "(root)" : parent}: ${[...raw].sort().join(" and ")} -> ${member}`)
  return out.sort()
}

describe("the sweep", () => {
  test("actually walked the assembled contract", () => {
    expect(routes.length).toBeGreaterThanOrEqual(100)
    expect(new Set(routes.map((route) => route.group)).size).toBeGreaterThanOrEqual(20)
    expect(routes.map((route) => route.name)).toContain("schedule.list")
    expect(routes.map((route) => route.name)).toContain("schedule.fires.list")
  })
})

describe("the endpoint namespace", () => {
  test("every endpoint declares an explicit operation id, spelled v2.<endpoint id>", () => {
    const offenders = routes
      .filter((route) => route.operationId !== `${VERSION_PREFIX}${route.name}`)
      .map((route) => `${route.group}: ${route.name} -> ${route.operationId ?? "(no OpenApi.Identifier annotation)"}`)
      .sort()
    expect(
      offenders,
      [
        "An endpoint's OpenAPI operation id is not `v2.<endpoint id>`.",
        "That id is what packages/sdk/openapi.json publishes and what the generated client turns into",
        "its container/method tree, so it is the public name of the route. Add",
        '`.annotateMerge(OpenApi.annotations({ identifier: "v2.<endpoint id>", summary, description }))`.',
      ].join("\n"),
    ).toEqual([])
  })

  test("endpoint ids are unique across the whole contract", () => {
    expect(
      duplicateKeys(routes, (route) => route.name),
      "Two endpoints share an id, so they share an operation id and the second one overwrites the first.",
    ).toEqual([])
  })

  test("METHOD + path pairs are unique across the whole contract", () => {
    expect(
      duplicateKeys(routes, (route) => `${route.method} ${route.path}`),
      "Two endpoints share a METHOD and path; one of them is unreachable and absent from the OpenAPI document.",
    ).toEqual([])
  })

  test("no operation id is a container for another", () => {
    expect(
      prefixOffenders(routes.map((route) => route.operationId ?? route.name)),
      [
        "An operation id is a strict dot-prefix of another one.",
        "The generated client nests by dot-segment, so the parent container would need the same name",
        "as both a method and a sub-container getter. Give the shorter route a leaf segment of its own",
        "(e.g. `calendar.schedule.get`, never bare `calendar.schedule`).",
      ].join("\n"),
    ).toEqual([])
  })

  test("sibling segments stay distinct once a generator normalizes them", () => {
    expect(
      siblingCollisions(routes.map((route) => route.operationId ?? route.name)),
      [
        "Two sibling segments of the operation-id tree collapse to one member name.",
        "This is the live form of the collision `87bc97c3b` fixed: the two routes become one accessor",
        "on the generated client and one of them is silently unreachable. Rename one segment.",
      ].join("\n"),
    ).toEqual([])
  })
})

describe("the guard bites (negative controls)", () => {

  const route = (name: string, method: string, path: string): Route => ({
    group: "server.calendar",
    name,
    operationId: `${VERSION_PREFIX}${name}`,
    method,
    path,
  })

  test("a duplicate endpoint id is reported by name", () => {
    expect(
      duplicateKeys(
        [
          route("calendar.fires.list", "GET", "/api/calendar/fires"),
          route("calendar.fires.list", "GET", "/api/calendar/fires-2"),
        ],
        (item) => item.name,
      ),
    ).toEqual(["calendar.fires.list <- calendar.fires.list, calendar.fires.list"])
  })

  test("a duplicate METHOD + path is reported by name", () => {
    expect(
      duplicateKeys(
        [
          route("calendar.fires.list", "GET", "/api/calendar/fires"),
          route("calendar.fires.recent", "GET", "/api/calendar/fires"),
        ],
        (item) => `${item.method} ${item.path}`,
      ),
    ).toEqual(["GET /api/calendar/fires <- calendar.fires.list, calendar.fires.recent"])
  })

  test("an operation id that contains another is reported", () => {
    expect(prefixOffenders(["v2.calendar.schedule", "v2.calendar.schedule.list", "v2.calendar.fires.list"])).toEqual([
      "v2.calendar.schedule is also the container for v2.calendar.schedule.list",
    ])
    expect(prefixOffenders(["v2.calendar.schedule.list", "v2.calendar.schedules.list"])).toEqual([])
  })

  test("two siblings that normalize to one member are reported", () => {
    expect(siblingCollisions(["v2.calendar.fires.listAll", "v2.calendar.fires.list_all"])).toEqual([
      "v2.calendar.fires: listAll and list_all -> listall",
    ])
    expect(siblingCollisions(["v2.messenger.account.list", "v2.messenger.Account.create"])).toEqual([
      "v2.messenger: Account and account -> account",
    ])
  })

  test("the normalizer is what makes two spellings one member", () => {
    expect(memberKey("listAll")).toBe(memberKey("list_all"))
    expect(memberKey("projectCopy")).toBe(memberKey("project-copy"))
    expect(memberKey("schedule")).not.toBe(memberKey("schedules"))
  })

  test("schedule.list beside fires.list is NOT a collision, and that is the point", () => {
    const live = ["v2.schedule.list", "v2.schedule.fires.list"]
    expect(siblingCollisions(live)).toEqual([])
    expect(prefixOffenders(live)).toEqual([])
    expect(live.map((id) => id.slice(id.lastIndexOf(".") + 1))).toEqual(["list", "list"])
  })
})
