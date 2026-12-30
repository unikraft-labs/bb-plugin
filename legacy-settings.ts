import type { PluginSettingDescriptor } from "@get-bb/plugin-sdk";
import {
  DEFAULT_IMAGE,
  DEFAULT_SETTINGS,
  METROS,
  pluginSettingsSchema,
  SETTING_DESCRIPTORS,
  type PluginSettings,
} from "./configuration";
import { sameSize, sizeLabel } from "./lib/sizes";

const label = "Moves to the page below";

export const LEGACY_DESCRIPTORS = {
  ukcToken: SETTING_DESCRIPTORS.ukcToken,
  ukcMetro: { type: "string", label: "Metro" },
  mode: { type: "string", label },
  ukcOrg: { type: "string", label },
  bastionUrl: { type: "string", label },
  bastionToken: { type: "string", label, secret: true },
  bastionImage: { type: "string", label },
  sandboxImage: { type: "string", label },
  sandboxRom: { type: "string", label },
  sandboxVcpus: { type: "number", label },
  sandboxMemoryMb: { type: "number", label },
  sandboxExtraEnv: { type: "string", label },
  sandboxPrepare: { type: "string", label },
  sandboxCooldownMs: { type: "number", label },
  sandboxTtl: { type: "string", label },
} satisfies Record<string, PluginSettingDescriptor>;

type Descriptors = typeof LEGACY_DESCRIPTORS;

export type LegacyValues = {
  [Key in keyof Descriptors]?: Descriptors[Key]["type"] extends "number"
    ? number | undefined
    : string | undefined;
};

const OLD_SIZE = { vcpus: 1, memoryMb: 4096 };
const OLD_IMAGE = "debian:latest";

function sizesFrom(
  values: LegacyValues,
): Pick<PluginSettings, "sizes" | "defaultSize"> {
  const { sizes, defaultSize } = DEFAULT_SETTINGS;
  const { sandboxVcpus, sandboxMemoryMb } = values;
  if (sandboxVcpus === undefined && sandboxMemoryMb === undefined) {
    return { sizes, defaultSize };
  }
  const old = {
    vcpus: sandboxVcpus ?? OLD_SIZE.vcpus,
    memoryMb: sandboxMemoryMb ?? OLD_SIZE.memoryMb,
  };
  const same = sizes.find((size) => sameSize(size, old));
  if (same !== undefined) return { sizes, defaultSize: same.name };
  const name = sizeLabel(old);
  return { sizes: [...sizes, { name, ...old }], defaultSize: name };
}

function imagesFrom(
  values: LegacyValues,
): Pick<PluginSettings, "images" | "defaultImage"> {
  const reference = values.sandboxImage?.trim() ?? "";
  if (reference === "" || reference === OLD_IMAGE) {
    return { images: [], defaultImage: DEFAULT_IMAGE.name };
  }
  const name = (reference.split("/").at(-1) ?? "").slice(0, 40);
  return { images: [{ name, reference }], defaultImage: name };
}

function envFrom(raw: string | undefined): unknown {
  try {
    return JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
}

export function fromLegacy(values: LegacyValues): PluginSettings {
  const metro = values.ukcMetro?.trim() ?? "";
  const parts: Record<string, unknown>[] = [
    sizesFrom(values),
    imagesFrom(values),
    { env: envFrom(values.sandboxExtraEnv) },
    { prepare: values.sandboxPrepare },
    { cooldownMs: values.sandboxCooldownMs },
    { ttl: values.sandboxTtl },
    { ukcOrg: values.ukcOrg },
    { otherMetro: METROS.includes(metro) ? "" : metro },
    { sandboxRom: values.sandboxRom },
    { bastionImage: values.bastionImage },
    { mode: values.mode },
    { bastionUrl: values.bastionUrl },
  ];
  return parts.reduce<PluginSettings>((settings, part) => {
    const next = pluginSettingsSchema.safeParse({ ...settings, ...part });
    return next.success ? next.data : settings;
  }, DEFAULT_SETTINGS);
}
