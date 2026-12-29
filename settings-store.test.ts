import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSettings } from "./settings-store";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "settings-store-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true });
});

function fakeBb() {
  const stored = new Map<string, unknown>();
  return {
    settings: {
      define: () => ({ get: async () => ({}), onChange: () => {} }),
    },
    storage: {
      kv: {
        get: async (key: string) => stored.get(key),
        set: async (key: string, value: unknown) => void stored.set(key, value),
      },
      experimental_directory: () => directory,
    },
  } as unknown as Pick<BbPluginApi, "settings" | "storage">;
}

describe("openSettings", () => {
  it("keeps the token of the managed bastion while the person uses their own", async () => {
    const store = await openSettings(fakeBb());
    const token = async () => (await store.connection()).bastionToken;
    const managedToken = await token();
    expect(managedToken).not.toBe("");

    await store.update({
      mode: "external",
      bastionUrl: "https://bastion.example.com",
      bastionToken: "own",
    });
    expect(await token()).toBe("own");

    await store.update({ mode: "managed" });
    expect(await token()).toBe(managedToken);
  });
});
