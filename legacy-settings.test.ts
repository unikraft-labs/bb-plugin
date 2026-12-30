import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "./configuration";
import { fromLegacy, type LegacyValues } from "./legacy-settings";

describe("fromLegacy", () => {
  it.each<[string, LegacyValues, object]>([
    ["no old values", {}, DEFAULT_SETTINGS],
    [
      "the size of a preset",
      { sandboxVcpus: 4, sandboxMemoryMb: 8192 },
      { sizes: DEFAULT_SETTINGS.sizes, defaultSize: "Large" },
    ],
    [
      "another size, with the old default memory",
      { sandboxVcpus: 8 },
      {
        sizes: [
          ...DEFAULT_SETTINGS.sizes,
          { name: "8 vCPU · 4 GiB", vcpus: 8, memoryMb: 4096 },
        ],
        defaultSize: "8 vCPU · 4 GiB",
      },
    ],
    [
      "the old default image",
      { sandboxImage: "debian:latest" },
      { images: [], defaultImage: DEFAULT_SETTINGS.defaultImage },
    ],
    [
      "another image",
      { sandboxImage: "index.unikraft.io/acme/web:latest" },
      {
        images: [
          { name: "web:latest", reference: "index.unikraft.io/acme/web:latest" },
        ],
        defaultImage: "web:latest",
      },
    ],
    ["a metro from the list", { ukcMetro: " fra " }, { otherMetro: "" }],
    ["a metro that is not in the list", { ukcMetro: "ams" }, { otherMetro: "ams" }],
    [
      "values that the bastion cannot use, next to good ones",
      {
        sandboxExtraEnv: "nope",
        sandboxTtl: "7d",
        sandboxPrepare: "make",
        mode: "external",
        bastionUrl: "https://bastion.example",
      },
      {
        env: {},
        ttl: "168h",
        prepare: "make",
        mode: "external",
        bastionUrl: "https://bastion.example",
      },
    ],
  ])("keeps %s", (_name, values, expected) => {
    expect(fromLegacy(values)).toMatchObject(expected);
  });
});
