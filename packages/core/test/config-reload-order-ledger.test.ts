import { describe, expect, test } from "bun:test"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"


const CONFIG_INFO_KEYS = new Set(Object.keys(Config.Info.fields))

const domainsFor = (key: string) => ConfigStoreWrite.staleDomains(new Set([key]))

describe("reload domain order", () => {
  test("device capacity is first, then the document precedes its readers", () => {
    expect(ConfigStoreWrite.RELOAD_DOMAINS.slice(0, 2)).toEqual(["devices", "instance_config"])
  })

  test("a write that stales both `instance_config` and a reader dispatches the document first", () => {
    expect(domainsFor("mcp")).toEqual(["instance_config", "mcp"])
    expect(domainsFor("formatter")).toEqual(["instance_config", "formatter"])
  })

  test("`snapshots` needs the document and nothing else", () => {
    expect(domainsFor("snapshots")).toEqual(["instance_config"])
  })

  test("staleDomains preserves RELOAD_DOMAINS order for a multi-key write", () => {
    const domains = ConfigStoreWrite.staleDomains(new Set(["mcp", "agents", "formatter", "models"]))
    expect(domains).toEqual(
      [...domains].sort(
        (a, b) => ConfigStoreWrite.RELOAD_DOMAINS.indexOf(a) - ConfigStoreWrite.RELOAD_DOMAINS.indexOf(b),
      ),
    )
    expect(domains[0]).toBe("instance_config")
  })

  test("the tier-2 domains are untouched by tier-3", () => {
    expect(domainsFor("agents")).toContain("agents")
    expect(domainsFor("commands")).toEqual(["commands"])
    expect(domainsFor("references")).toEqual(["references"])
    expect(domainsFor("models")).toEqual(["catalog", "offline"])
  })

  test("an unrelated key stales nothing", () => {
    expect(domainsFor("folder_bookmarks")).toEqual([])
  })
})

describe("RESTART_REQUIRED_KEYS — the keys this instance admits it cannot apply live", () => {
  test("every entry is a real Config.Info key", () => {
    for (const key of ConfigStoreWrite.RESTART_REQUIRED_KEYS.keys()) {
      expect(CONFIG_INFO_KEYS.has(key), `"${key}" is on the restart ledger but is not a Config.Info key`).toBe(true)
    }
  })

  test("every entry carries a reason that names a mechanism", () => {
    for (const [key, reason] of ConfigStoreWrite.RESTART_REQUIRED_KEYS) {
      expect(reason.length, `"${key}" needs a reason that survives being read`).toBeGreaterThan(120)
    }
  })

  test("RATCHET — a key that acquired a reload trigger must be dropped from the ledger", () => {
    for (const key of ConfigStoreWrite.RESTART_REQUIRED_KEYS.keys()) {
      expect(
        domainsFor(key),
        `"${key}" now has a reload domain, so it CAN apply live — delete its RESTART_REQUIRED_KEYS entry`,
      ).toEqual([])
    }
  })

  test("the ledger is EMPTY — every config write this instance accepts, it can make live", () => {
    expect([...ConfigStoreWrite.RESTART_REQUIRED_KEYS.keys()]).toEqual([])
    expect(ConfigStoreWrite.restartRequired(new Set(["folder_bookmarks"]))).toEqual([])
  })

  test("…and `restartRequired` still BITES (negative control)", () => {
    const synthetic: ReadonlyMap<string, string> = new Map([["future_key", "a synthetic reason"]])
    expect(ConfigStoreWrite.restartRequired(new Set(["future_key", "folder_bookmarks"]), synthetic)).toEqual(["future_key"])
    expect(ConfigStoreWrite.restartRequired(new Set(["folder_bookmarks"]), synthetic)).toEqual([])
  })
})
