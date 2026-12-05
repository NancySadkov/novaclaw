import { describe, expect, test } from "bun:test"
import { fromPasswd, lookup, meaningful } from "./account-name"

describe("the account's full name", () => {
  test("is the full name, not the login name it adds nothing to", () => {
    expect(meaningful("  Ada Lovelace \r\n", "ada")).toBe("Ada Lovelace")
    expect(meaningful("ADA", "ada")).toBeUndefined()
    expect(meaningful("", "ada")).toBeUndefined()
  })

  test("reads the first comment field of a passwd line", () => {
    expect(fromPasswd("ada:x:1000:1000:Ada Lovelace,Room 1,,:/home/ada:/bin/bash")).toBe("Ada Lovelace")
    expect(fromPasswd("svc:x:998:998::/var/lib/svc:/usr/sbin/nologin")).toBe("")
    expect(fromPasswd("")).toBe("")
  })

  test("asks each platform the right question", async () => {
    const asked: string[] = []
    const answer = (text: string) => async (command: string, args: readonly string[]) => {
      asked.push([command, ...args.slice(0, 1)].join(" "))
      return text
    }
    expect(await lookup("darwin", "ada", answer("Ada Lovelace\n"))).toBe("Ada Lovelace")
    expect(await lookup("linux", "ada", answer("ada:x:1000:1000:Ada Lovelace,,,:/home/ada:/bin/bash\n"))).toBe("Ada Lovelace")
    expect(await lookup("win32", "ada", answer("\r\n"))).toBeUndefined()
    expect(asked).toEqual(["id -F", "getent passwd", "powershell.exe -NoProfile"])
  })
})
