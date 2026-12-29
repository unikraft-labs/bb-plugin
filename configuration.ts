import type { PluginSettingDescriptor } from "@get-bb/plugin-sdk";
import { z } from "zod";

const GO_DURATION =
  /^\+?(?:0|(?:(?:\d+\.?\d*|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+)$/u;

function isDuration(value: string): boolean {
  return GO_DURATION.test(value);
}

function isPositiveDuration(value: string): boolean {
  return isDuration(value) && /[1-9]/u.test(value);
}

function blankOr(check: (value: string) => boolean) {
  return (value: string) => value.trim() === "" || check(value.trim());
}

export const SETTING_DESCRIPTORS = {
  mode: {
    type: "select",
    label: "Mode",
    description:
      "Managed lets this plugin create and delete the bastion on Unikraft Cloud. External points it at a bastion you run yourself.",
    options: ["managed", "external"],
    default: "managed",
  },
  ukcToken: {
    type: "string",
    label: "Unikraft Cloud token",
    description: "Required in managed mode.",
    secret: true,
  },
  ukcMetro: {
    type: "string",
    label: "Unikraft Cloud metro",
    description: "The metro the bastion and every sandbox run in, such as fra.",
  },
  ukcOrg: {
    type: "string",
    label: "Unikraft Cloud organisation",
    description:
      "The organisation console links point at. Managed mode reads it from the token; external mode needs it for those links.",
  },
  bastionUrl: {
    type: "string",
    label: "Bastion URL",
    description:
      "Base URL of the bastion, without the /v1 suffix. Managed mode fills this in when the bastion starts.",
  },
  bastionToken: {
    type: "string",
    label: "Bastion token",
    description:
      "Bearer token for the bastion's control API. Managed mode generates one on first use.",
    secret: true,
  },
  bastionImage: {
    type: "string",
    label: "Bastion image",
    description: "A change applies after you stop and start the bastion.",
    default: "index.unikraft.io/plugins/bb-bastion:latest",
  },
  bastionVcpus: {
    type: "number",
    label: "Bastion vCPUs",
    description: "A change applies after you stop and start the bastion.",
    default: 1,
    experimental_schema: z.number().int().min(1),
  },
  bastionMemoryMb: {
    type: "number",
    label: "Bastion memory (MiB)",
    description: "A change applies after you stop and start the bastion.",
    default: 1024,
    experimental_schema: z.number().int().min(128),
  },
  sandboxImage: {
    type: "string",
    label: "Sandbox base image",
    description: "Any image with a glibc dynamic loader and /bin/sh. The plugin ROM supplies git, curl, TLS roots and the Claude Code CLI whenever the image lacks them.",
    default: "debian:latest",
  },
  sandboxRom: {
    type: "string",
    label: "Sandbox ROM",
    description:
      "Leave empty to use the ROM published for the bb version this server runs. In managed mode, the bastion changes to a new ROM by itself when no sandbox runs.",
  },
  sandboxVcpus: {
    type: "number",
    label: "Sandbox vCPUs",
    default: 1,
    experimental_schema: z.number().int().min(1),
  },
  sandboxMemoryMb: {
    type: "number",
    label: "Sandbox memory (MiB)",
    default: 4096,
    experimental_schema: z.number().int().min(256),
  },
  sandboxExtraEnv: {
    type: "string",
    label: "Sandbox environment",
    description: "A JSON object of environment variables added to every sandbox.",
    experimental_multiline: true,
    default: "{}",
  },
  sandboxPrepare: {
    type: "string",
    label: "Sandbox prepare commands",
    description:
      "Shell commands, one per line, run once inside every new sandbox before its first turn. The base image already ships the Claude Code CLI; add extra tools here.",
    experimental_multiline: true,
    default: "",
  },
  sandboxPrepareTimeout: {
    type: "string",
    label: "Sandbox prepare timeout",
    description:
      "How long the prepare commands may run before the sandbox is given up on, as a Go duration.",
    default: "5m",
    experimental_schema: z
      .string()
      .refine(
        blankOr(isPositiveDuration),
        "Enter a duration longer than zero, such as 5m or 90s.",
      ),
  },
  sandboxCooldownMs: {
    type: "number",
    label: "Scale-to-zero cooldown (ms)",
    default: 5000,
    experimental_schema: z.number().int().min(1),
  },
  sandboxTtl: {
    type: "string",
    label: "Sandbox lifetime",
    description:
      "How long a stopped sandbox survives before Unikraft Cloud deletes it, as a Go duration.",
    default: "168h",
    experimental_schema: z
      .string()
      .refine(blankOr(isDuration), "Enter a duration, such as 168h or 90m."),
  },
  templateEnabled: {
    type: "boolean",
    label: "Warm a sandbox template",
    default: true,
  },
  listenPort: {
    type: "number",
    label: "Sandbox listen port",
    description: "The loopback port each sandbox's daemon dials inside its microVM.",
    default: 7443,
    experimental_schema: z.number().int().min(1).max(65_535),
  },
} satisfies Record<string, PluginSettingDescriptor>;

export type SettingDescriptors = typeof SETTING_DESCRIPTORS;

export interface SettingValues {
  mode: string;
  ukcToken: string | undefined;
  ukcMetro: string | undefined;
  ukcOrg: string | undefined;
  bastionUrl: string | undefined;
  bastionToken: string | undefined;
  bastionImage: string;
  bastionVcpus: number;
  bastionMemoryMb: number;
  sandboxImage: string;
  sandboxRom: string | undefined;
  sandboxVcpus: number;
  sandboxMemoryMb: number;
  sandboxExtraEnv: string;
  sandboxPrepare: string;
  sandboxPrepareTimeout: string;
  sandboxCooldownMs: number;
  sandboxTtl: string;
  templateEnabled: boolean;
  listenPort: number;
}

export interface ResolvedSandbox {
  image: string;
  rom: string;
  vcpus: number;
  memoryMb: number;
  extraEnv: Record<string, string>;
  prepare: string[];
  prepareTimeout: string;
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
  bastionVcpus: number;
  bastionMemoryMb: number;
  sandbox: ResolvedSandbox;
  templateEnabled: boolean;
  listenPort: number;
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

export const SETTING_LABELS: Record<string, string> = {
  ukcToken: "Unikraft Cloud token",
  ukcMetro: "Unikraft Cloud metro",
  ukcOrg: "Unikraft Cloud organisation",
  bastionUrl: "Bastion URL",
  bastionToken: "Bastion token",
  sandboxRom: "Sandbox ROM",
};

const INVALID_SETTINGS: Record<string, string> = {
  sandboxExtraEnv: "Sandbox environment must be a JSON object of strings.",
  sandboxPrepareTimeout:
    "Sandbox prepare timeout must be a duration longer than zero, such as 5m.",
  sandboxTtl: "Sandbox lifetime must be a duration, such as 168h.",
};

export function describeMissing(missing: string[]): string {
  const names = missing
    .filter((key) => !(key in INVALID_SETTINGS))
    .map((key) => SETTING_LABELS[key] ?? key);
  const invalid = missing.flatMap((key) => INVALID_SETTINGS[key] ?? []);
  return [
    ...(names.length === 0
      ? []
      : [`Unikraft Cloud needs ${names.join(", ")} in its plugin settings.`]),
    ...(invalid.length === 0
      ? []
      : ["Correct the Unikraft Cloud plugin settings.", ...invalid]),
  ].join(" ");
}

function trimmed(value: string | undefined): string {
  return (value ?? "").trim();
}

function parseExtraEnv(raw: string): Record<string, string> | null {
  const text = raw.trim();
  if (text === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    return null;
  }
  const entries: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") return null;
    entries[key] = value;
  }
  return entries;
}

function parsePrepare(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/u, "");
}

export function resolve(
  values: SettingValues,
  bbVersion: string,
): ResolveResult {
  const missing: string[] = [];
  const mode = values.mode === "external" ? "external" : "managed";
  const ukcToken = trimmed(values.ukcToken);
  const ukcMetro = trimmed(values.ukcMetro);
  const ukcOrg = trimmed(values.ukcOrg);
  const bastionUrl = normalizeBaseUrl(trimmed(values.bastionUrl));
  const bastionToken = trimmed(values.bastionToken);

  if (mode === "managed") {
    if (ukcToken === "") missing.push("ukcToken");
    if (ukcMetro === "") missing.push("ukcMetro");
    if (bastionToken === "") missing.push("bastionToken");
  } else {
    if (bastionUrl === "") missing.push("bastionUrl");
    if (bastionToken === "") missing.push("bastionToken");
  }

  const rom = trimmed(values.sandboxRom);
  const resolvedRom = rom === "" ? defaultSandboxRom(bbVersion) : rom;
  if (bbVersion === "" && rom === "") missing.push("sandboxRom");

  const extraEnv = parseExtraEnv(values.sandboxExtraEnv);
  if (extraEnv === null) missing.push("sandboxExtraEnv");

  const { sandboxImage, sandboxPrepareTimeout, sandboxTtl } =
    SETTING_DESCRIPTORS;
  const prepareTimeout =
    trimmed(values.sandboxPrepareTimeout) || sandboxPrepareTimeout.default;
  if (!isPositiveDuration(prepareTimeout)) missing.push("sandboxPrepareTimeout");
  const ttl = trimmed(values.sandboxTtl) || sandboxTtl.default;
  if (!isDuration(ttl)) missing.push("sandboxTtl");

  if (missing.length > 0) return { missing };

  return {
    mode,
    ukcToken,
    ukcMetro,
    ukcOrg,
    bastionUrl,
    bastionToken,
    bastionImage: values.bastionImage,
    bastionVcpus: values.bastionVcpus,
    bastionMemoryMb: values.bastionMemoryMb,
    sandbox: {
      image: trimmed(values.sandboxImage) || sandboxImage.default,
      rom: resolvedRom,
      vcpus: values.sandboxVcpus,
      memoryMb: values.sandboxMemoryMb,
      extraEnv: extraEnv ?? {},
      prepare: parsePrepare(values.sandboxPrepare),
      prepareTimeout,
      cooldownMs: Math.max(1, values.sandboxCooldownMs),
      ttl,
    },
    templateEnabled: values.templateEnabled,
    listenPort: values.listenPort,
  };
}
