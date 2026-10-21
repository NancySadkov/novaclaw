import { describe, expect, test } from "bun:test"
import { Context } from "effect"
import { HttpApi, HttpApiMiddleware, OpenApi } from "effect/unstable/httpapi"
import { makeDefaultApi } from "../src/api"
import { InvalidRequestError, SessionNotFoundError } from "../src/errors"


class TestLocationMiddleware extends HttpApiMiddleware.Service<TestLocationMiddleware>()(
  "@novaclaw/protocol/test/openapi-tags/LocationMiddleware",
) {}

class TestSessionLocationMiddleware extends HttpApiMiddleware.Service<TestSessionLocationMiddleware>()(
  "@novaclaw/protocol/test/openapi-tags/SessionLocationMiddleware",
  { error: [InvalidRequestError, SessionNotFoundError] },
) {}

class TestWorkspaceRoutingMiddleware extends HttpApiMiddleware.Service<TestWorkspaceRoutingMiddleware>()(
  "@novaclaw/protocol/test/openapi-tags/WorkspaceRoutingMiddleware",
) {}

const Api = makeDefaultApi({
  locationMiddleware: TestLocationMiddleware,
  sessionLocationMiddleware: TestSessionLocationMiddleware,
  workspaceRoutingMiddleware: TestWorkspaceRoutingMiddleware,
})

type Tag = { readonly name: string; readonly description?: string }
type Operation = { readonly tags?: readonly string[] }
type Spec = {
  readonly info: { readonly title: string; readonly description?: string }
  readonly tags: readonly Tag[]
  readonly paths: Record<string, Record<string, Operation | undefined>>
}

const spec = OpenApi.fromApi(Api) as unknown as Spec

const METHODS = ["get", "post", "put", "delete", "patch"] as const

const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.flatMap((method) => {
    const operation = item[method]
    return operation ? [{ route: `${method.toUpperCase()} ${path}`, tags: operation.tags ?? [] }] : []
  }),
)

const groupsWithoutTitle: string[] = []
HttpApi.reflect(Api, {
  onGroup({ group }) {
    if (Context.getOrElse(group.annotations, OpenApi.Title, () => undefined) === undefined)
      groupsWithoutTitle.push(group.identifier)
  },
  onEndpoint() {},
})

describe("the OpenAPI taxonomy", () => {
  test("the sweep found the whole surface", () => {
    expect(spec.tags.length).toBeGreaterThanOrEqual(28)
    expect(operations.length).toBeGreaterThanOrEqual(140)
  })

  test("every group names itself, so no operation is filed under a fallback", () => {
    expect(groupsWithoutTitle).toEqual([])
  })

  test("no operation is tagged with its group's identifier", () => {
    const filedUnderAnIdentifier = operations.filter((operation) =>
      operation.tags.some((tag) => tag.startsWith("server.")),
    )
    expect(filedUnderAnIdentifier.map((operation) => operation.route)).toEqual([])
  })

  test("tag names are unique, as OpenAPI 3.1 requires", () => {
    const names = spec.tags.map((tag) => tag.name)
    const duplicated = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))]
    expect(duplicated).toEqual([])
  })

  test("every tag an operation carries is one the document declares", () => {
    const declared = new Set(spec.tags.map((tag) => tag.name))
    const undeclared = operations.filter((operation) => operation.tags.some((tag) => !declared.has(tag)))
    expect(undeclared.map((operation) => `${operation.route} -> ${operation.tags.join(",")}`)).toEqual([])
  })

  test("every tag says what its section is", () => {
    const silent = spec.tags.filter((tag) => (tag.description ?? "").trim() === "")
    expect(silent.map((tag) => tag.name)).toEqual([])
  })

  test("every operation carries exactly one tag", () => {
    const wrong = operations.filter((operation) => operation.tags.length !== 1)
    expect(wrong.map((operation) => `${operation.route} -> ${operation.tags.length}`)).toEqual([])
  })
})
