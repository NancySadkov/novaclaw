import { describe, expect, test } from "bun:test"
import { devicePolicyChange, devicePolicyDraft, parseDevicePolicy } from "./scheduler-device-policy"

describe("parseDevicePolicy", () => {
  test("blank means no policy, not zero", () => {
    expect(parseDevicePolicy({ concurrency: "", minRunSeconds: "", prefillTimeoutSeconds: "", locality: "" })).toEqual({
      ok: true,
      concurrency: undefined,
      minRunMs: undefined,
      prefillTimeoutMs: undefined,
      locality: undefined,
    })
  })

  test("seconds are stored as milliseconds, and locality passes through", () => {
    expect(
      parseDevicePolicy({ concurrency: "3", minRunSeconds: "12", prefillTimeoutSeconds: "900", locality: "lan" }),
    ).toEqual({
      ok: true,
      concurrency: 3,
      minRunMs: 12_000,
      prefillTimeoutMs: 900_000,
      locality: "lan",
    })
  })

  test("a cap below one is refused with a plain message", () => {
    const parsed = parseDevicePolicy({ concurrency: "0", minRunSeconds: "", prefillTimeoutSeconds: "", locality: "" })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.message).toContain("1 or more")
  })

  test("a negative stickiness window is refused", () => {
    const parsed = parseDevicePolicy({ concurrency: "", minRunSeconds: "-1", prefillTimeoutSeconds: "", locality: "" })
    expect(parsed.ok).toBe(false)
  })

  test("a prefill ceiling outside 10–1800 s is refused rather than clamped", () => {
    for (const seconds of ["9", "1801", "many"]) {
      const parsed = parseDevicePolicy({
        concurrency: "",
        minRunSeconds: "",
        prefillTimeoutSeconds: seconds,
        locality: "",
      })
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.message).toContain("10 and 1800")
    }
  })
})

describe("devicePolicyChange", () => {
  test("an existing declared device is patched in place and preserves its endpoints", () => {
    const change = devicePolicyChange({
      deviceKey: "spark",
      devices: { spark: { endpoints: ["http://host:8010"], concurrency: 4 } },
      values: { concurrency: 2 },
    })
    expect(change).toMatchObject({ deviceID: "spark", created: false, clear: [] })
    expect(change.entry).toEqual({ endpoints: ["http://host:8010"], concurrency: 2 })
  })

  test("a blanked field is listed for DELETION rather than written as a value", () => {
    const change = devicePolicyChange({
      deviceKey: "spark",
      devices: { spark: { endpoints: ["http://host:8010"], concurrency: 4, minRunMs: 5_000 } },
      values: { minRunMs: 9_000 },
    })
    expect(change.clear).toEqual(["concurrency"])
    expect(change.entry).toEqual({ endpoints: ["http://host:8010"], minRunMs: 9_000 })
  })

  test("clearing stickiness writes 0 — the live-effective spelling — rather than deleting it", () => {
    const change = devicePolicyChange({
      deviceKey: "spark",
      devices: { spark: { endpoints: ["http://host:8010"], concurrency: 4, minRunMs: 5_000 } },
      values: { concurrency: 4 },
    })
    expect(change.entry).toEqual({ endpoints: ["http://host:8010"], concurrency: 4, minRunMs: 0 })
    expect(change.clear).not.toContain("minRunMs")
  })

  test("a device key with no row yet is keyed exactly as the scheduler named it", () => {
    const change = devicePolicyChange({
      deviceKey: "http://192.168.178.40:8010",
      devices: {},
      values: { concurrency: 1 },
    })
    expect(change).toMatchObject({ deviceID: "http://192.168.178.40:8010", created: true })
    expect(change.entry).toEqual({ endpoints: [], concurrency: 1 })
  })

  test("a PER-MODEL device key holds its own policy — the row is never refused", () => {
    const change = devicePolicyChange({
      deviceKey: "provider.example/deepseek-v4-flash-vision-exp",
      devices: {},
      values: { concurrency: 1, minRunMs: 600_000 },
    })
    expect(change).toMatchObject({ deviceID: "provider.example/deepseek-v4-flash-vision-exp", created: true })
    expect(change.entry).toEqual({ endpoints: [], concurrency: 1, minRunMs: 600_000 })
  })

  test("a draft seeds from the stored entry, in seconds", () => {
    expect(
      devicePolicyDraft({ concurrency: 2, minRunMs: 12_000, prefillTimeoutMs: 900_000, locality: "local" }),
    ).toEqual({
      concurrency: "2",
      minRunSeconds: "12",
      prefillTimeoutSeconds: "900",
      locality: "local",
    })
  })

  test("an UNDECLARED slice shows the running default explicitly, not a blank field", () => {
    expect(devicePolicyDraft({ concurrency: 2 }, 600_000).minRunSeconds).toBe("600")
    expect(devicePolicyDraft({ concurrency: 2, minRunMs: 12_000 }, 600_000).minRunSeconds).toBe("12")
    expect(devicePolicyDraft({ concurrency: 2 }).minRunSeconds).toBe("")
  })

  test("a cleared prefill ceiling is deleted, and a set one rides the entry", () => {
    const cleared = devicePolicyChange({
      deviceKey: "spark",
      devices: { spark: { endpoints: ["http://host:8010"], concurrency: 4, prefillTimeoutMs: 900_000 } },
      values: { concurrency: 4 },
    })
    expect(cleared.entry).toEqual({ endpoints: ["http://host:8010"], concurrency: 4 })
    expect(cleared.clear).toContain("prefillTimeoutMs")
    const set = devicePolicyChange({
      deviceKey: "spark",
      devices: { spark: { endpoints: ["http://host:8010"] } },
      values: { prefillTimeoutMs: 900_000 },
    })
    expect(set.entry).toEqual({ endpoints: ["http://host:8010"], prefillTimeoutMs: 900_000 })
    expect(set.clear).not.toContain("prefillTimeoutMs")
  })
})
