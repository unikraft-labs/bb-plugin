import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  defaultSandboxRom,
  describeMissing,
  parseSettings,
  resolve,
  type Connection,
  type PluginSettings,
} from "./configuration";

const CONNECTION: Connection = {
  ukcToken: "token",
  ukcMetro: "fra",
  bastionToken: "bastion-token",
};

function resolveWith(
  settings: Partial<PluginSettings>,
  connection: Partial<Connection> = {},
  bbVersion = "0.43.1",
) {
  return resolve(
    { ...DEFAULT_SETTINGS, ...settings },
    { ...CONNECTION, ...connection },
    bbVersion,
  );
}

describe("resolve", () => {
  it("gives a sandbox the default size, the default image and the ROM of this bb", () => {
    expect(
      resolveWith({
        defaultSize: "Large",
        images: [{ name: "Web", reference: "acme/web:latest" }],
        defaultImage: "Web",
      }),
    ).toMatchObject({
      sandbox: {
        vcpus: 4,
        memoryMb: 8192,
        image: "acme/web:latest",
        rom: defaultSandboxRom("0.43.1"),
      },
    });
  });

  it.each([
    ["the credentials", {}, { ukcToken: " ", ukcMetro: "" }, "1", ["ukcToken", "ukcMetro"]],
    ["the URL of an external bastion", { mode: "external" }, { ukcToken: "" }, "1", ["bastionUrl"]],
    ["a ROM when the bb version is unknown", {}, {}, "", ["sandboxRom"]],
  ] as const)("reports that %s is missing", (_name, settings, connection, version, missing) => {
    expect(resolveWith(settings, connection, version)).toEqual({ missing });
  });

  it.each([
    ["keeps an explicit ROM", { sandboxRom: "example/rom:1" }, { sandbox: { rom: "example/rom:1" } }],
    ["uses another metro in place of the selected one", { otherMetro: "ams" }, { ukcMetro: "ams" }],
    [
      "strips trailing slashes from the bastion URL",
      { bastionUrl: "https://bastion.example///" },
      { bastionUrl: "https://bastion.example" },
    ],
    [
      "reads one prepare command from each line that is not empty",
      { prepare: "  first  \n\n second \n  " },
      { sandbox: { prepare: ["first", "second"] } },
    ],
  ])("%s", (_name, settings, expected) => {
    expect(resolveWith(settings)).toMatchObject(expected);
  });
});

describe("parseSettings", () => {
  const small = { name: "Small", vcpus: 1, memoryMb: 2048 };

  it.each<[string, Partial<PluginSettings>, string]>([
    ["a lifetime in days", { ttl: "7d" }, "Enter a duration"],
    ["a lifetime with no unit", { ttl: "168" }, "Enter a duration"],
    ["a cooldown of zero", { cooldownMs: 0 }, "longer than zero"],
    [
      "too many vCPUs",
      { sizes: [{ ...small, vcpus: 32 }], defaultSize: "Small" },
      "Enter 1 to 16 vCPUs.",
    ],
    [
      "two sizes with one name",
      { sizes: [small, { ...small, name: "small" }], defaultSize: "Small" },
      "The name small is in use.",
    ],
    [
      "an image with the name of the built-in one",
      { images: [{ name: "default", reference: "ubuntu:latest" }] },
      "The name default is in use.",
    ],
    ["a default size that is not in the list", { sizes: [small] }, "No size has the name Standard."],
    ["a default image that is not in the list", { defaultImage: "Web" }, "No image has the name Web."],
  ])("refuses %s", (_name, change, message) => {
    expect(() => parseSettings({ ...DEFAULT_SETTINGS, ...change })).toThrow(message);
  });

  it.each(["0", "1h30m", "1.5h", " 90s "])("accepts a lifetime of %j", (ttl) => {
    expect(parseSettings({ ...DEFAULT_SETTINGS, ttl }).ttl).toBe(ttl.trim());
  });
});

describe("describeMissing", () => {
  it("names what is missing and where to enter it", () => {
    expect(describeMissing(["ukcToken", "ukcMetro"])).toBe(
      "Unikraft Cloud needs a token and a metro. Open Settings → Plugins → Unikraft Cloud Sandbox.",
    );
  });
});
