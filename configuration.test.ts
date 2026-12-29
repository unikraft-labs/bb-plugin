import { describe, expect, it } from "vitest";
import {
  defaultSandboxRom,
  describeMissing,
  isResolved,
  resolve,
  type SettingValues,
} from "./configuration";

function values(overrides: Partial<SettingValues> = {}): SettingValues {
  return {
    mode: "managed",
    ukcToken: "token",
    ukcMetro: "fra",
    ukcOrg: undefined,
    bastionUrl: undefined,
    bastionToken: "bastion-token",
    bastionImage: "index.unikraft.io/plugins/bb-bastion:latest",
    bastionVcpus: 1,
    bastionMemoryMb: 1024,
    sandboxImage: "debian:latest",
    sandboxRom: undefined,
    sandboxVcpus: 1,
    sandboxMemoryMb: 4096,
    sandboxExtraEnv: "{}",
    sandboxPrepare: "curl -fsSL https://claude.ai/install.sh | bash",
    sandboxPrepareTimeout: "5m",
    sandboxCooldownMs: 5000,
    sandboxTtl: "168h",
    templateEnabled: true,
    listenPort: 7443,
    ...overrides,
  };
}

describe("resolve", () => {
  it("resolves a managed configuration", () => {
    const result = resolve(values(), "0.43.1");
    expect(isResolved(result)).toBe(true);
    if (!isResolved(result)) return;
    expect(result.mode).toBe("managed");
    expect(result.sandbox.rom).toBe(defaultSandboxRom("0.43.1"));
    expect(result.sandbox.extraEnv).toEqual({});
  });

  it("keeps the organisation override", () => {
    const result = resolve(values({ ukcOrg: " acme " }), "0.43.1");
    expect(isResolved(result)).toBe(true);
    if (!isResolved(result)) return;
    expect(result.ukcOrg).toBe("acme");
  });

  it("reports the credentials a managed configuration lacks", () => {
    const result = resolve(
      values({ ukcToken: "  ", ukcMetro: undefined }),
      "0.43.1",
    );
    expect(result).toEqual({ missing: ["ukcToken", "ukcMetro"] });
  });

  it("requires a URL in external mode and ignores the cloud token", () => {
    const result = resolve(
      values({ mode: "external", ukcToken: undefined, ukcMetro: undefined }),
      "0.43.1",
    );
    expect(result).toEqual({ missing: ["bastionUrl"] });
  });

  it("strips trailing slashes from the bastion URL", () => {
    const result = resolve(
      values({ mode: "external", bastionUrl: "https://bastion.example///" }),
      "0.43.1",
    );
    expect(isResolved(result) && result.bastionUrl).toBe(
      "https://bastion.example",
    );
  });

  it("keeps an explicit ROM over the derived one", () => {
    const result = resolve(values({ sandboxRom: "example/rom:pinned" }), "");
    expect(isResolved(result) && result.sandbox.rom).toBe("example/rom:pinned");
  });

  it("needs a ROM when the bb version is unknown", () => {
    const result = resolve(values(), "");
    expect(result).toEqual({ missing: ["sandboxRom"] });
  });

  it("parses the sandbox environment", () => {
    const result = resolve(
      values({ sandboxExtraEnv: '{"HTTP_PROXY":"http://proxy:3128"}' }),
      "0.43.1",
    );
    expect(isResolved(result) && result.sandbox.extraEnv).toEqual({
      HTTP_PROXY: "http://proxy:3128",
    });
  });

  it("reads one prepare command per non-empty line", () => {
    const result = resolve(
      values({ sandboxPrepare: "  first  \n\n second \n  " }),
      "0.43.1",
    );
    expect(isResolved(result) && result.sandbox.prepare).toEqual([
      "first",
      "second",
    ]);
    expect(isResolved(result) && result.sandbox.prepareTimeout).toBe("5m");
  });

  it("uses the default for an empty image or duration", () => {
    const result = resolve(
      values({ sandboxImage: " ", sandboxPrepareTimeout: "", sandboxTtl: "" }),
      "0.43.1",
    );
    expect(isResolved(result) && result.sandbox).toMatchObject({
      image: "debian:latest",
      prepareTimeout: "5m",
      ttl: "168h",
    });
  });

  it.each([
    ["sandboxTtl", "7d"],
    ["sandboxTtl", "168"],
    ["sandboxTtl", "-1h"],
    ["sandboxPrepareTimeout", "5 m"],
    ["sandboxPrepareTimeout", "0s"],
  ])("rejects a %s of %j, which stops the bastion", (key, value) => {
    expect(resolve(values({ [key]: value }), "0.43.1")).toEqual({
      missing: [key],
    });
  });

  it.each(["0", "1h30m", "1.5h", " 90s "])("accepts a lifetime of %j", (ttl) => {
    const result = resolve(values({ sandboxTtl: ttl }), "0.43.1");
    expect(isResolved(result) && result.sandbox.ttl).toBe(ttl.trim());
  });

  it("raises a cooldown of zero, which stops the bastion", () => {
    const result = resolve(values({ sandboxCooldownMs: 0 }), "0.43.1");
    expect(isResolved(result) && result.sandbox.cooldownMs).toBe(1);
  });

  it("resolves no prepare commands from an empty setting", () => {
    const result = resolve(values({ sandboxPrepare: "  \n " }), "0.43.1");
    expect(isResolved(result) && result.sandbox.prepare).toEqual([]);
  });

  it("rejects a sandbox environment that is not a string map", () => {
    expect(resolve(values({ sandboxExtraEnv: '{"A":1}' }), "0.43.1")).toEqual({
      missing: ["sandboxExtraEnv"],
    });
    expect(resolve(values({ sandboxExtraEnv: "nope" }), "0.43.1")).toEqual({
      missing: ["sandboxExtraEnv"],
    });
  });
});

describe("describeMissing", () => {
  it("separates an empty setting from one with a value to correct", () => {
    expect(describeMissing(["ukcToken", "sandboxTtl"])).toBe(
      "Unikraft Cloud needs Unikraft Cloud token in its plugin settings. " +
        "Correct the Unikraft Cloud plugin settings. " +
        "Sandbox lifetime must be a duration, such as 168h.",
    );
  });
});
