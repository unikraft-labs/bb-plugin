import { createHash } from "node:crypto";
import type { ResolvedSettings } from "../configuration";
import { BastionError, createBastionClient, unwrap } from "./client";
import { pinImage } from "./registry";
import { isUnauthorized, type FetchLike } from "./transport";

export const BASTION_INSTANCE_NAME = "bb-bastion";
export const BASTION_CONFIG_ROM_NAME = "bb-bastion-config";
export const BASTION_CONFIG_MOUNT = "/etc/bb-bastion";
export const BASTION_CONFIG_FILE = "config.yaml";
export const BASTION_INTERNAL_PORT = 8080;
export const BASTION_PUBLIC_PORT = 443;
export const SANDBOX_NAME_PREFIX = "bbx-";
const TEMPLATE_NAME_PREFIX = `${SANDBOX_NAME_PREFIX}tpl-`;
export const SANDBOX_LISTEN_PORT = 7443;
const SANDBOX_PREPARE_TIMEOUT = "5m";
const BASTION_VCPUS = 1;
const BASTION_MEMORY_MB = 1024;
export const PROXY_HEARTBEAT_REWRITE_MS = 3_600_000;
export const PROXY_WAKE_TIMEOUT = "10s";
export const SWEEP_INTERVAL = "5m";
export const SANDBOX_ROM_ENV = "BB_BASTION_SANDBOX_ROM";
export const BASTION_IMAGE_ENV = "BB_PLUGIN_BASTION_IMAGE";
export const CONFIG_HASH_ENV = "BB_PLUGIN_CONFIG_HASH";

export function isTemplateSeed(sandboxName: string): boolean {
  return sandboxName.startsWith(TEMPLATE_NAME_PREFIX);
}

export interface UkcInstance {
  uuid: string;
  name: string;
  state: string;
  env?: Record<string, string>;
  service_group?: { domains?: { fqdn?: string }[] };
}

export interface BastionInstance {
  uuid: string;
  name: string;
  state: string;
  url: string | null;
  env: Record<string, string>;
}

export interface StartResult {
  uuid: string;
  url: string;
  created: boolean;
}

export interface StopResult {
  deleted: boolean;
}

export type SyncResult = "current" | "waiting" | "restarted";

export interface LifecycleOptions {
  settings: ResolvedSettings;
  fetch?: FetchLike;
  signal?: AbortSignal;
  report?: (text: string) => void;
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class UkcError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = "UkcError";
    this.status = status;
  }
}

export function ukcBaseUrl(metro: string): string {
  return metro.includes("://")
    ? metro.replace(/\/+$/u, "")
    : `https://api.${metro}.unikraft.cloud`;
}

export const UKC_CONSOLE_URL = "https://console.unikraft.cloud";

export function consoleInstanceUrl(
  org: string,
  metro: string,
  name: string,
): string {
  return `${UKC_CONSOLE_URL}/org/${encodeURIComponent(org)}/instances/${encodeURIComponent(metro)}/${encodeURIComponent(name)}`;
}

export function consoleOrgUrl(org: string): string {
  return `${UKC_CONSOLE_URL}/org/${encodeURIComponent(org)}/instances`;
}

export function ukcOrgFromToken(token: string): string {
  const raw = token.trim();
  if (raw === "") return "";
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64").toString("utf8");
  } catch {
    return "";
  }
  const user = decoded.split(":")[0] ?? "";
  const subject = user.startsWith("robot$") ? user.slice("robot$".length) : user;
  const name = subject.split(".")[0] ?? "";
  return /^[a-z0-9][a-z0-9_-]*$/iu.test(name) ? name : "";
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function yamlMap(
  entries: Record<string, string>,
  indent: string,
): string[] {
  return Object.keys(entries)
    .sort()
    .map((key) => `${indent}${key}: ${yamlString(entries[key] ?? "")}`);
}

export function renderBastionConfig(settings: ResolvedSettings): string {
  const extraEnv = yamlMap(settings.sandbox.extraEnv, "    ");
  const prepare = settings.sandbox.prepare.map(
    (command) => `    - ${yamlString(command)}`,
  );
  const lines = [
    "ukc:",
    `  metro: ${yamlString(settings.ukcMetro)}`,
    "sandbox:",
    `  image: ${yamlString(settings.sandbox.image)}`,
    `  vcpus: ${settings.sandbox.vcpus}`,
    `  memory_mb: ${settings.sandbox.memoryMb}`,
    `  listen_port: ${SANDBOX_LISTEN_PORT}`,
    `  name_prefix: ${yamlString(SANDBOX_NAME_PREFIX)}`,
    `  ttl: ${yamlString(settings.sandbox.ttl)}`,
    "  scale_to_zero:",
    `    cooldown_ms: ${settings.sandbox.cooldownMs}`,
    "  extra_env:",
    ...(extraEnv.length === 0 ? ["    {}"] : extraEnv),
    ...(prepare.length === 0 ? ["  prepare: []"] : ["  prepare:", ...prepare]),
    `  prepare_timeout: ${yamlString(SANDBOX_PREPARE_TIMEOUT)}`,
    "template:",
    "  enabled: true",
    "proxy:",
    `  heartbeat_rewrite_ms: ${PROXY_HEARTBEAT_REWRITE_MS}`,
    `  wake_timeout: ${yamlString(PROXY_WAKE_TIMEOUT)}`,
    "sweep:",
    `  interval: ${yamlString(SWEEP_INTERVAL)}`,
  ];
  return `${lines.join("\n")}\n`;
}

function bastionEnv(settings: ResolvedSettings): Record<string, string> {
  return {
    UKC_TOKEN: settings.ukcToken,
    UKC_METRO: settings.ukcMetro,
    BASTION_TOKEN: settings.bastionToken,
    [SANDBOX_ROM_ENV]: settings.sandbox.rom,
    [BASTION_IMAGE_ENV]: settings.bastionImage,
    // The platform does not return the contents of an inline ROM, and it masks
    // the value of a token, so syncBastion compares this hash to find a changed
    // setting.
    [CONFIG_HASH_ENV]: createHash("sha256")
      .update(settings.ukcToken)
      .update(renderBastionConfig(settings))
      .digest("hex"),
  };
}

function configRom(settings: ResolvedSettings): Record<string, unknown> {
  return {
    name: BASTION_CONFIG_ROM_NAME,
    at: BASTION_CONFIG_MOUNT,
    files: [
      {
        path: BASTION_CONFIG_FILE,
        encoding: "text",
        data: renderBastionConfig(settings),
      },
    ],
  };
}

export function buildCreateRequest(
  settings: ResolvedSettings,
): Record<string, unknown> {
  return {
    name: BASTION_INSTANCE_NAME,
    image: settings.bastionImage,
    vcpus: BASTION_VCPUS,
    memory_mb: BASTION_MEMORY_MB,
    autostart: true,
    restart_policy: "always",
    env: bastionEnv(settings),
    service_group: {
      services: [
        {
          port: BASTION_PUBLIC_PORT,
          destination_port: BASTION_INTERNAL_PORT,
          handlers: ["tls", "http"],
        },
      ],
    },
    roms: [configRom(settings)],
  };
}

export function instanceUrl(instance: UkcInstance): string | null {
  const fqdn = instance.service_group?.domains?.[0]?.fqdn;
  if (fqdn === undefined || fqdn === "") return null;
  return `https://${fqdn.replace(/\.$/u, "")}`;
}

async function ukcCall<T>(
  options: LifecycleOptions,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const call = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization: `Bearer ${options.settings.ukcToken}`,
  };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (options.signal !== undefined) init.signal = options.signal;
  const response = await call(
    `${ukcBaseUrl(options.settings.ukcMetro)}${path}`,
    init,
  );
  const text = await response.text();
  let envelope: {
    status?: string;
    message?: string;
    data?: T;
    errors?: { status?: number }[];
  };
  try {
    envelope = JSON.parse(text) as typeof envelope;
  } catch {
    throw new UkcError(
      `Unikraft Cloud returned HTTP ${response.status} without a JSON body.`,
      response.status,
    );
  }
  if (!response.ok || envelope.status === "error") {
    throw new UkcError(
      response.status === 401
        ? "Unikraft Cloud refused the token. Make a new one in the console and paste it in the plugin settings."
        : (envelope.message ??
          `Unikraft Cloud returned HTTP ${response.status}.`),
      envelope.errors?.[0]?.status ?? response.status,
    );
  }
  if (envelope.data === undefined) {
    throw new UkcError("Unikraft Cloud returned no data.", null);
  }
  return envelope.data;
}

function toBastionInstance(instance: UkcInstance): BastionInstance {
  return {
    uuid: instance.uuid,
    name: instance.name,
    state: instance.state,
    url: instanceUrl(instance),
    env: instance.env ?? {},
  };
}

export async function findBastionInstance(
  options: LifecycleOptions,
): Promise<BastionInstance | null> {
  const data = await ukcCall<{ instances?: UkcInstance[] }>(
    options,
    "GET",
    "/v1/instances?details=true",
  );
  const instance = (data.instances ?? []).find(
    (candidate) =>
      candidate.name === BASTION_INSTANCE_NAME && candidate.state !== "deleted",
  );
  return instance === undefined ? null : toBastionInstance(instance);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function waitUntilReady(
  options: LifecycleOptions,
  url: string,
): Promise<void> {
  const timeout = options.readyTimeoutMs ?? 180_000;
  const interval = options.pollIntervalMs ?? 2_000;
  const sleep = options.sleep ?? defaultSleep;
  const client = createBastionClient(
    { bastionUrl: url, bastionToken: options.settings.bastionToken },
    options.fetch,
  );
  let waited = 0;
  let last = "The bastion did not become ready.";
  for (;;) {
    options.signal?.throwIfAborted();
    try {
      const envelope = await client.health.getHealth();
      if (envelope.status === "success" && envelope.data?.ready === true) return;
      last = envelope.message ?? "The bastion is not ready yet.";
    } catch (error) {
      if (isUnauthorized(error)) throw error;
      last = error instanceof Error ? error.message : String(error);
    }
    if (waited >= timeout) break;
    await sleep(interval);
    waited += interval;
  }
  throw new BastionError(last, null);
}

function runs(instance: BastionInstance, settings: ResolvedSettings): boolean {
  const env = bastionEnv(settings);
  return [SANDBOX_ROM_ENV, BASTION_IMAGE_ENV, CONFIG_HASH_ENV].every(
    (key) => instance.env[key] === env[key],
  );
}

async function waitUntilStopped(options: LifecycleOptions): Promise<void> {
  const interval = options.pollIntervalMs ?? 500;
  const sleep = options.sleep ?? defaultSleep;
  for (let waited = 0; waited < 60_000; waited += interval) {
    // The platform shows a changed environment only after the instance
    // stops, so until then a health answer comes from the old process.
    const instance = await findBastionInstance(options);
    if (instance !== null && runs(instance, options.settings)) return;
    await sleep(interval);
  }
  throw new UkcError(
    "The bastion did not restart within a minute. Run `bb unikraft-cloud bastion start`.",
    null,
  );
}

async function waitAndWarm(
  options: LifecycleOptions,
  url: string,
): Promise<void> {
  options.report?.("Waiting for the bastion…");
  await waitUntilReady(options, url);
  options.report?.("Warming the sandbox template…");
  const client = createBastionClient(
    { bastionUrl: url, bastionToken: options.settings.bastionToken },
    options.fetch,
  );
  await client.template.warmTemplate({ body: {} });
}

async function withPinnedImages(
  options: LifecycleOptions,
): Promise<ResolvedSettings> {
  const { settings } = options;
  const pin = async (reference: string): Promise<string> => {
    try {
      const pinned = await pinImage(
        reference,
        settings.ukcToken,
        options.fetch,
      );
      return pinned ?? reference;
    } catch (error) {
      options.report?.(
        `Using ${reference} without its digest: ${error instanceof Error ? error.message : String(error)}`,
      );
      return reference;
    }
  };
  const [bastionImage, rom] = await Promise.all([
    pin(settings.bastionImage),
    pin(settings.sandbox.rom),
  ]);
  return { ...settings, bastionImage, sandbox: { ...settings.sandbox, rom } };
}

export async function startBastion(
  options: LifecycleOptions,
): Promise<StartResult> {
  const { settings, report } = options;
  if (settings.mode === "external") {
    if (settings.bastionUrl === "") {
      throw new BastionError("External mode needs a bastion URL.", null);
    }
    report?.("Waiting for the bastion…");
    await waitUntilReady(options, settings.bastionUrl);
    return { uuid: "", url: settings.bastionUrl, created: false };
  }

  const existing = await findBastionInstance(options);
  let instance: BastionInstance;
  let created = false;
  if (existing === null) {
    report?.("Creating the bastion instance…");
    const data = await ukcCall<{ instances?: UkcInstance[] }>(
      options,
      "POST",
      "/v1/instances",
      buildCreateRequest(await withPinnedImages(options)),
    );
    const record = data.instances?.[0];
    if (record === undefined) {
      throw new UkcError("Unikraft Cloud created no instance.", null);
    }
    instance = toBastionInstance(record);
    created = true;
  } else {
    report?.("Reusing the bastion instance…");
    instance = existing;
    if (instance.state === "stopped") {
      await ukcCall<unknown>(options, "PUT", "/v1/instances/start", [
        { uuid: instance.uuid },
      ]);
    }
  }

  if (instance.url === null) {
    throw new UkcError(
      "The bastion instance has no public domain; delete it and start again.",
      null,
    );
  }

  await waitAndWarm(options, instance.url);

  return { uuid: instance.uuid, url: instance.url, created };
}

export async function syncBastion(
  options: LifecycleOptions,
): Promise<SyncResult> {
  const { settings } = options;
  if (settings.mode === "external") return "current";
  const [publishedImage, publishedRom] = await Promise.all(
    [settings.bastionImage, settings.sandbox.rom].map((reference) =>
      pinImage(reference, settings.ukcToken, options.fetch),
    ),
  );

  const instance = await findBastionInstance(options);
  if (instance === null || instance.url === null) return "current";
  if (instance.state !== "running") return "current";
  const bastionImage = publishedImage ?? instance.env[BASTION_IMAGE_ENV];
  const rom = publishedRom ?? instance.env[SANDBOX_ROM_ENV];
  if (bastionImage === undefined || rom === undefined) return "current";
  const wanted = {
    ...settings,
    bastionImage,
    sandbox: { ...settings.sandbox, rom },
  };
  if (runs(instance, wanted)) return "current";

  const client = createBastionClient(
    { bastionUrl: instance.url, bastionToken: settings.bastionToken },
    options.fetch,
  );
  // The restart cuts the connection of each sandbox that starts or runs.
  const { sandboxes } = unwrap(await client.sandboxes.listSandboxes());
  const busy = sandboxes.some(
    ({ name, state }) =>
      !isTemplateSeed(name) &&
      (state === "creating" || state === "running"),
  );
  if (busy) return "waiting";

  options.report?.(
    `Restarting the bastion with the saved settings, the image ${bastionImage} and the sandbox ROM ${rom}…`,
  );
  const target = { uuid: instance.uuid };
  await ukcCall<unknown>(options, "PATCH", "/v1/instances", [
    { ...target, prop: "image", op: "set", value: bastionImage },
    { ...target, prop: "env", op: "add", value: bastionEnv(wanted) },
    { ...target, prop: "roms", op: "set", value: [configRom(wanted)] },
  ]);
  await ukcCall<unknown>(options, "PUT", "/v1/instances/stop", [target]);
  await ukcCall<unknown>(options, "PUT", "/v1/instances/start", [target]);
  await waitUntilStopped({ ...options, settings: wanted });
  await waitAndWarm(options, instance.url);
  return "restarted";
}

export async function stopBastion(
  options: LifecycleOptions,
): Promise<StopResult> {
  if (options.settings.mode === "external") return { deleted: false };
  const existing = await findBastionInstance(options);
  if (existing === null) return { deleted: false };
  options.report?.("Deleting the bastion instance…");
  await ukcCall<unknown>(options, "DELETE", "/v1/instances", [
    { uuid: existing.uuid },
  ]);
  return { deleted: true };
}
