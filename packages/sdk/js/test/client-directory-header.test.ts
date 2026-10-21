import { describe, expect, test } from "bun:test"
import { createNovaclawClient } from "../src/v2/client"

const captureUrl = async (input: {
  readonly directory?: string
  readonly header?: string
  readonly method?: string
}) => {
  let seen: URL | undefined
  let seenHeader: string | null = null as string | null
  const client = createNovaclawClient({
    baseUrl: "http://localhost:4096",
    ...(input.directory === undefined ? {} : { directory: input.directory }),
    fetch: async (request: Request) => {
      seen = new URL(request.url)
      seenHeader = request.headers.get("x-novaclaw-directory")
      return new Response(JSON.stringify({ data: { directory: "x" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  } as never)
  const options = input.header === undefined ? undefined : { headers: { "x-novaclaw-directory": input.header } }
  if ((input.method ?? "GET") === "GET") await client.v2.location.get(undefined, options as never)
  else await client.v2.session.create({} as never, options as never)
  return { url: seen!, header: seenHeader }
}

describe("the directory a request names survives the trip", () => {
  const paths = [
    ["a plain windows path", "C:\\Users\\nancy\\code"],
    ["a path holding a literal percent", "C:\\Users\\nancy\\weird%dir"],
    ["a path that looks percent-encoded", "C:\\Users\\nancy\\100%20done"],
  ] as const

  for (const [label, directory] of paths) {
    test(`${label}: a configured directory reaches the query RAW`, async () => {
      const { url } = await captureUrl({ directory })
      expect(url.searchParams.get("location[directory]")).toBe(directory)
      expect(url.searchParams.get("directory")).toBe(directory)
    })

    test(`${label}: a MANUALLY set header reaches the query raw too`, async () => {
      const { url } = await captureUrl({ header: encodeURIComponent(directory) })
      expect(url.searchParams.get("location[directory]")).toBe(directory)
    })

    test(`${label}: the header itself stays ENCODED on a POST`, async () => {
      const { header, url } = await captureUrl({ directory, method: "POST" })
      expect(header).toBe(encodeURIComponent(directory))
      expect(url.searchParams.get("location[directory]")).toBeNull()
    })
  }

  test("a header that is not valid percent-encoding is passed through, not thrown on", async () => {
    const { url } = await captureUrl({ header: "C:\\already%raw" })
    expect(url.searchParams.get("location[directory]")).toBe("C:\\already%raw")
  })
})
