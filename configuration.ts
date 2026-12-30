import type { PluginSettingDescriptor } from "@get-bb/plugin-sdk";
import { z } from "zod";

const METRO_LABELS: Record<string, string> = {
  fra: "Frankfurt (fra)",
  dal: "Dallas (dal)",
  sfo: "San Francisco (sfo)",
  was: "Washington (was)",
  sin: "Singapore (sin)",
};

export const METROS = Object.keys(METRO_LABELS);

export const SETTING_DESCRIPTORS = {
  ukcToken: {
    type: "string",
    label: "Unikraft Cloud token",
    description:
      "Make one in the Unikraft Cloud console: your organization, Settings, API keys.",
    secret: true,
  },
  ukcMetro: {
    type: "select",
    label: "Metro",
    description:
      "The place where your sandboxes run. Select the one nearest to you.",
    options: METROS,
    experimental_optionLabels: METRO_LABELS,
  },
} satisfies Record<string, PluginSettingDescriptor>;

export interface Connection {
  ukcToken: string;
  ukcMetro: string;
  bastionToken: string;
}

export const DEFAULT_IMAGE_REPOSITORY = "community/bb-sandbox-base";
export const DEFAULT_IMAGE = {
  name: "Default",
  reference: `index.unikraft.io/${DEFAULT_IMAGE_REPOSITORY}:2026-12-30-2`,
};

const GO_DURATION =
  /^\+?(?:0|(?:(?:\d+\.?\d*|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+)$/u;

const text = z.string().trim();
const name = text
  .min(1, "Enter a name.")
  .max(40, "Use a name of 40 characters or fewer.");

const sizeSchema = z.object({
  name,
  vcpus: z
    .number()
    .int("Enter a whole number of vCPUs.")
    .min(1, "Enter 1 to 16 vCPUs.")
    .max(16, "Enter 1 to 16 vCPUs."),
  memoryMb: z
    .number()
    .int("Enter a whole number of MiB.")
    .min(256, "Enter 256 to 65536 MiB of memory.")
    .max(65_536, "Enter 256 to 65536 MiB of memory."),
});

const imageSchema = z.object({
  name,
  reference: text.min(1, "Enter an image, such as debian:latest."),
});

export type SandboxSize = z.infer<typeof sizeSchema>;
export type SandboxImage = z.infer<typeof imageSchema>;

const fields = z.object({
  sizes: z.array(sizeSchema).min(1, "Keep one size or more.").max(20),
  defaultSize: z.string(),
  images: z.array(imageSchema).max(20),
  defaultImage: z.string(),
  env: z.record(z.string().min(1), z.string()),
  prepare: z.string(),
  cooldownMs: z
    .number()
    .int("Enter a whole number of milliseconds.")
    .min(1, "Enter a time longer than zero."),
  ttl: text.regex(GO_DURATION, "Enter a duration, such as 168h or 90m."),
  ukcOrg: text,
  otherMetro: text,
  sandboxRom: text,
  bastionImage: text.min(1, "Enter an image."),
  mode: z.enum(["managed", "external"]),
  bastionUrl: text,
});

export type PluginSettings = z.infer<typeof fields>;

export function sameName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

export function allImages(
  settings: Pick<PluginSettings, "images">,
): SandboxImage[] {
  return [DEFAULT_IMAGE, ...settings.images];
}

export const pluginSettingsSchema = fields.superRefine((settings, context) => {
  const refuse = (message: string) =>
    context.addIssue({ code: "custom", message });
  const { sizes, defaultSize, defaultImage } = settings;
  for (const entries of [sizes, allImages(settings)]) {
    const twice = entries.find((entry, index) =>
      entries.slice(0, index).some((other) => sameName(other.name, entry.name)),
    );
    if (twice !== undefined) {
      refuse(`The name ${twice.name} is in use. Enter another name.`);
    }
  }
  if (!sizes.some((size) => size.name === defaultSize)) {
    refuse(`No size has the name ${defaultSize}. Select another default size.`);
  }
  if (!allImages(settings).some((image) => image.name === defaultImage)) {
    refuse(
      `No image has the name ${defaultImage}. Select another default image.`,
    );
  }
});

export const SETTING_KEYS = Object.keys(fields.shape) as (keyof PluginSettings)[];

export const DEFAULT_SETTINGS: PluginSettings = {
  sizes: [
    { name: "Small", vcpus: 1, memoryMb: 2048 },
    { name: "Standard", vcpus: 2, memoryMb: 4096 },
    { name: "Large", vcpus: 4, memoryMb: 8192 },
  ],
  defaultSize: "Standard",
  images: [],
  defaultImage: DEFAULT_IMAGE.name,
  env: {},
  prepare: "",
  cooldownMs: 5000,
  ttl: "168h",
  ukcOrg: "",
  otherMetro: "",
  sandboxRom: "",
  bastionImage: "index.unikraft.io/plugins/bb-bastion:latest",
  mode: "managed",
  bastionUrl: "",
};

export function parseSettings(value: unknown): PluginSettings {
  const result = pluginSettingsSchema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(result.error.issues[0]?.message ?? "The settings are invalid.");
}

export interface ResolvedSandbox {
  image: string;
  rom: string;
  vcpus: number;
  memoryMb: number;
  extraEnv: Record<string, string>;
  prepare: string[];
  cooldownMs: number;
  ttl: string;
}

export interface ResolvedSettings {
  mode: "managed" | "external";
  ukcToken: string;
  ukcMetro: string;
  ukcOrg: string;
  bastionUrl: string;
  bastionToken: string;
  bastionImage: string;
  sandbox: ResolvedSandbox;
}

export interface MissingSettings {
  missing: string[];
}

export type ResolveResult = ResolvedSettings | MissingSettings;

export const ROM_REPOSITORY = "index.unikraft.io/plugins/bb-sandbox";

export function defaultSandboxRom(bbVersion: string): string {
  return `${ROM_REPOSITORY}:${bbVersion}`;
}

export function isResolved(result: ResolveResult): result is ResolvedSettings {
  return !("missing" in result);
}

const MISSING_LABELS: Record<string, string> = {
  ukcToken: "a token",
  ukcMetro: "a metro",
  bastionUrl: "the URL of your bastion",
  sandboxRom: "a sandbox ROM",
};

export function describeMissing(missing: string[]): string {
  const names = missing.map((key) => MISSING_LABELS[key] ?? key);
  return `Unikraft Cloud needs ${names.join(" and ")}. Open Settings → Plugins → Unikraft Cloud Sandbox.`;
}

export function resolve(
  settings: PluginSettings,
  connection: Connection,
  bbVersion: string,
): ResolveResult {
  const { mode } = settings;
  const ukcToken = connection.ukcToken.trim();
  const ukcMetro = settings.otherMetro || connection.ukcMetro;
  const bastionUrl = settings.bastionUrl.replace(/\/+$/u, "");
  const size = settings.sizes.find(({ name }) => name === settings.defaultSize);
  const image = allImages(settings).find(
    ({ name }) => name === settings.defaultImage,
  );

  const missing = Object.entries({
    ...(mode === "managed" ? { ukcToken, ukcMetro } : { bastionUrl }),
    sandboxRom: settings.sandboxRom || bbVersion,
  })
    .filter(([, value]) => value === "")
    .map(([key]) => key);
  if (missing.length > 0) return { missing };

  return {
    mode,
    ukcToken,
    ukcMetro,
    ukcOrg: settings.ukcOrg,
    bastionUrl,
    bastionToken: connection.bastionToken,
    bastionImage: settings.bastionImage,
    sandbox: {
      image: (image ?? DEFAULT_IMAGE).reference,
      rom: settings.sandboxRom || defaultSandboxRom(bbVersion),
      vcpus: size?.vcpus ?? 2,
      memoryMb: size?.memoryMb ?? 4096,
      extraEnv: settings.env,
      prepare: settings.prepare
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
      cooldownMs: settings.cooldownMs,
      ttl: settings.ttl,
    },
  };
}
