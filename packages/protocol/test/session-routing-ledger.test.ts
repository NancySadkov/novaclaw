import { describe, expect, test } from "bun:test"
import { HttpApi, HttpApiMiddleware } from "effect/unstable/httpapi"
import { makeDefaultApi } from "../src/api"
import { InvalidRequestError, SessionNotFoundError } from "../src/errors"


class TestLocationMiddleware extends HttpApiMiddleware.Service<TestLocationMiddleware>()(
  "@novaclaw/protocol/test/session-routing/LocationMiddleware",
) {}
class TestSessionLocationMiddleware extends HttpApiMiddleware.Service<TestSessionLocationMiddleware>()(
  "@novaclaw/protocol/test/session-routing/SessionLocationMiddleware",
  { error: [InvalidRequestError, SessionNotFoundError] },
) {}
class TestWorkspaceRoutingMiddleware extends HttpApiMiddleware.Service<TestWorkspaceRoutingMiddleware>()(
  "@novaclaw/protocol/test/session-routing/WorkspaceRoutingMiddleware",
) {}

const Api = makeDefaultApi({
  locationMiddleware: TestLocationMiddleware,
  sessionLocationMiddleware: TestSessionLocationMiddleware,
  workspaceRoutingMiddleware: TestWorkspaceRoutingMiddleware,
})

type Route = { group: string; name: string; path: string; routed: boolean; routingAt: number; bindingAt: number }

const routes: Route[] = []
HttpApi.reflect(Api, {
  onGroup() {},
  onEndpoint({ endpoint, group }) {
    routes.push({
      group: group.identifier,
      name: endpoint.name,
      path: endpoint.path,
      routed: [...endpoint.middlewares].some((key) => key === (TestWorkspaceRoutingMiddleware as never)),
      routingAt: [...endpoint.middlewares].indexOf(TestWorkspaceRoutingMiddleware as never),
      bindingAt: [...endpoint.middlewares].indexOf(TestSessionLocationMiddleware as never),
    })
  },
})

const sessionScoped = routes.filter((route) => route.path.includes(":sessionID"))

describe("session-scoped routes are workspace-routed", () => {
  test("the sweep found session-scoped routes at all", () => {
    expect(sessionScoped.length).toBeGreaterThan(8)
  })

  test("🔴 every route naming a :sessionID carries workspace routing", () => {
    expect(
      sessionScoped
        .filter((route) => !route.routed)
        .map((route) => `${route.group} > ${route.name} (${route.path}) is not workspace-routed`),
    ).toEqual([])
  })

  test("🔴 workspace routing is OUTERMOST — routed away before local services are bound", () => {
    const binding = sessionScoped.filter((route) => route.bindingAt >= 0)
    expect(binding.length).toBeGreaterThan(5)
    expect(
      binding
        .filter((route) => !(route.routingAt > route.bindingAt))
        .map(
          (route) =>
            `${route.group} > ${route.name}: workspace routing (${route.routingAt}) is not outside session-location ` +
            `binding (${route.bindingAt}) — this request would bind local services before discovering it belongs ` +
            `to another machine`,
        ),
    ).toEqual([])
  })

  test("the check can fail (negative control)", () => {
    const unscoped = routes.filter((route) => !route.path.includes(":sessionID"))
    expect(unscoped.length).toBeGreaterThan(0)
    expect(unscoped.some((route) => !route.routed)).toBe(true)
  })
})
