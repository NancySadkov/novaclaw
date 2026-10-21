import { describe, expect, test } from "bun:test"
import { endpointCredentialPatch } from "./endpoint-credentials"

describe("endpointCredentialPatch", () => {
  test("files the key under the CANONICAL endpoint identity, not the bytes typed", () => {
    expect(endpointCredentialPatch({ url: "https://api.example.com/v1/", next: " sk-1 " })).toEqual({
      "https://api.example.com/v1": "sk-1",
    })
  })

  test("an empty field writes an EMPTY STRING, which is what clears the row", () => {
    expect(endpointCredentialPatch({ url: "https://api.example.com/v1", next: "" })).toEqual({
      "https://api.example.com/v1": "",
    })
  })

  test("no endpoint means no write — never a row for a server nobody named", () => {
    expect(endpointCredentialPatch({ url: undefined, next: "sk-1" })).toBeUndefined()
    expect(endpointCredentialPatch({ url: "", next: "sk-1" })).toBeUndefined()
    expect(endpointCredentialPatch({ url: "not a url", next: "sk-1" })).toBeUndefined()
  })

  test("two endpoints are two rows, and neither is shared by name", () => {
    expect(endpointCredentialPatch({ url: "https://a.example/v1", next: "sk-a" })).toEqual({
      "https://a.example/v1": "sk-a",
    })
    expect(endpointCredentialPatch({ url: "https://b.example/v1", next: "sk-b" })).toEqual({
      "https://b.example/v1": "sk-b",
    })
  })
})
