import {
  cliCommand,
  defineCli,
  defineRpcContract,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { BbBastionPluginApi } from "./bastion/api/index";
import type { models } from "./bastion/api/api/index.gen";
import { createBastionClient, unwrap } from "./bastion/client";
import {
  consoleInstanceUrl,
  consoleOrgUrl,
  isTemplateSeed,
  startBastion,
  stopBastion,
  syncBastion,
  ukcOrgFromToken,
} from "./bastion/lifecycle";
import { isUnauthorized } from "./bastion/transport";
import {
  DEFAULT_IMAGE,
  describeMissing,
  isResolved,
  resolve,
  sameName,
  SETTING_KEYS,
  type ResolvedSettings,
  type SandboxImage,
} from "./configuration";
import { formatImageGuide, STARTER_DOCKERFILE } from "./image-guide";
import { registerEnvironment } from "./providers/environment";
import { isNotFound, registerMachine } from "./providers/machine";
import { registerServerAccess } from "./providers/server-access";
import { describeError, type ProviderStatus } from "./providers/status";
import { openSettings, type SettingsPatch } from "./settings-store";
import { runTunnel } from "./tunnel/mux";

export const BASTION_CHANGED = "bastion-changed";

export const DISPLACED_MESSAGE =
  "Another bb server uses this bastion with the same token and took its tunnel. " +
  "A bastion serves one bb server. Start a separate bastion for this server, " +
  "or select Start bastion to take this one back.";

const PENDING_UPDATE_MESSAGE =
  "The bastion restarts with the saved settings and sandbox ROM when no sandbox runs.";

const OTHER_BASTION_MESSAGE =
  "Another bb, or an earlier install of this plugin, started the bastion in this metro. " +
  "To use it here, stop it and start it again. To leave it alone, select another metro.";

const OWN_TOKEN_MESSAGE =
  "Your bastion refused the token. Enter its URL and its token again under Advanced.";

const TUNNEL_GRACE_MS = 15_000;

const STARTING_MESSAGE = "The bastion starts. This can take up to a minute.";

const sandboxSchema = z.object({
  id: z.string(),
  name: z.string(),
  instanceUuid: z.string(),
  privateFqdn: z.string(),
  state: z.string(),
  vcpus: z.number(),
  memoryMb: z.number(),
  fqdn: z.string().nullable(),
  services: z.array(z.object({ port: z.number(), url: z.string() })),
  lastActivityAt: z.string().nullable(),
  createdAt: z.string(),
});
export type SandboxView = z.infer<typeof sandboxSchema>;

const statusSchema = z.object({
  mode: z.string(),
  configured: z.boolean(),
  missing: z.array(z.string()),
  message: z.string().nullable(),
  bastionUrl: z.string(),
  starting: z.boolean(),
  tunnelConnected: z.boolean(),
  pendingUpdate: z.string().nullable(),
  ready: z.boolean(),
  version: z.string().nullable(),
  metro: z.string().nullable(),
  org: z.string().nullable(),
  consoleUrl: z.string().nullable(),
  template: z.object({ key: z.string(), state: z.string() }).nullable(),
  counts: z
    .object({
      total: z.number(),
      standby: z.number(),
      running: z.number(),
    })
    .nullable(),
  error: z.string().nullable(),
});
export type BastionStatus = z.infer<typeof statusSchema>;

const templateSchema = z.object({ key: z.string(), state: z.string() });

const sizeSchema = z.object({
  name: z.string(),
  vcpus: z.number(),
  memoryMb: z.number(),
});
const imageSchema = z.object({ name: z.string(), reference: z.string() });

const settingsShape = z.object({
  sizes: z.array(sizeSchema),
  defaultSize: z.string(),
  images: z.array(imageSchema),
  defaultImage: z.string(),
  env: z.record(z.string(), z.string()),
  prepare: z.string(),
  cooldownMs: z.number(),
  ttl: z.string(),
  ukcOrg: z.string(),
  otherMetro: z.string(),
  sandboxRom: z.string(),
  bastionImage: z.string(),
  mode: z.enum(["managed", "external"]),
  bastionUrl: z.string(),
});

const settingsViewSchema = settingsShape.extend({ builtInImage: imageSchema });
export type SettingsView = z.infer<typeof settingsViewSchema>;

export const rpcContract = defineRpcContract({
  "bastion.status": { input: z.null(), output: statusSchema },
  "bastion.start": {
    input: z.null(),
    output: z.object({ url: z.string(), created: z.boolean() }),
  },
  "bastion.stop": {
    input: z.null(),
    output: z.object({ deleted: z.boolean() }),
  },
  "sandboxes.list": {
    input: z.null(),
    output: z.object({ sandboxes: z.array(sandboxSchema) }),
  },
  "sandboxes.get": {
    input: z.object({ threadId: z.string() }),
    output: z.object({
      sandbox: sandboxSchema.nullable(),
      consoleUrl: z.string().nullable(),
    }),
  },
  "sandboxes.deleteAll": {
    input: z.null(),
    output: z.object({ deleted: z.array(z.string()) }),
  },
  "template.warm": {
    input: z.object({ force: z.boolean().optional() }),
    output: templateSchema,
  },
  "settings.read": { input: z.null(), output: settingsViewSchema },
  "settings.update": {
    input: settingsShape.extend({ bastionToken: z.string() }).partial(),
    output: settingsViewSchema,
  },
});

function toSandboxView(sandbox: models.SandboxResponseData): SandboxView {
  return {
    // A restarted bastion reads the ID from the instance name, which cannot
    // hold the underscore of a bb thread ID.
    id: sandbox.id.replace(/^thr-/u, "thr_"),
    name: sandbox.name,
    instanceUuid: sandbox.instance_uuid,
    privateFqdn: sandbox.private_fqdn,
    state: sandbox.state,
    vcpus: sandbox.vcpus,
    memoryMb: sandbox.memory_mb,
    fqdn: sandbox.fqdn ?? null,
    services: (sandbox.services ?? []).map((service) => ({
      port: service.port,
      url: service.url,
    })),
    lastActivityAt: sandbox.last_activity_at ?? null,
    createdAt: sandbox.created_at,
  };
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  const store = await openSettings(bb);

  let bbVersion = "";
  let resolved: ResolvedSettings | null = null;
  let missing: string[] = [];
  let health: models.HealthResponseData | null = null;
  let healthError: string | null = null;
  let tunnelConnected = false;
  let tunnelDisplaced = false;
  let restartTunnel: (() => void) | null = null;
  // Wakes a displaced tunnel; only Start and settings changes call it.
  let resumeTunnel: (() => void) | null = null;
  let updateWaiting = false;
  let starting = false;
  let startError: string | null = null;
  let tunnelDueAt = 0;
  let launched: ResolvedSettings | null = null;
  let lastTask: Promise<unknown> = Promise.resolve();

  async function readBbVersion(): Promise<string> {
    if (bbVersion !== "") return bbVersion;
    try {
      bbVersion = (await bb.sdk.system.version()).currentVersion;
    } catch (error) {
      bb.log.warn(`could not read the bb version: ${describeError(error)}`);
    }
    return bbVersion;
  }

  async function reload(): Promise<void> {
    const result = resolve(
      store.settings(),
      await store.connection(),
      await readBbVersion(),
    );
    if (isResolved(result)) {
      resolved = result;
      missing = [];
    } else {
      resolved = null;
      missing = result.missing;
    }
  }

  function client(): BbBastionPluginApi {
    if (resolved === null) throw new Error(describeMissing(missing));
    if (resolved.bastionUrl === "") {
      throw new Error("The Unikraft Cloud bastion has not been started yet.");
    }
    return createBastionClient(resolved);
  }

  function isStarting(): boolean {
    return starting || (!tunnelConnected && Date.now() < tunnelDueAt);
  }

  function status(): ProviderStatus {
    if (resolved === null) {
      return { kind: "setup-required", message: describeMissing(missing) };
    }
    if (isStarting()) return { kind: "unavailable", message: STARTING_MESSAGE };
    if (resolved.bastionUrl === "") {
      return {
        kind: "setup-required",
        message:
          "Start the Unikraft Cloud bastion in Settings → Plugins → Unikraft Cloud Sandbox.",
      };
    }
    if (health === null || !health.ready) {
      return {
        kind: "unavailable",
        message: healthError ?? "The Unikraft Cloud bastion is not ready yet.",
      };
    }
    if (!tunnelConnected) {
      return {
        kind: "unavailable",
        message: tunnelDisplaced
          ? DISPLACED_MESSAGE
          : "The plugin has no tunnel to the Unikraft Cloud bastion.",
      };
    }
    return { kind: "ready" };
  }

  function publish(): void {
    try {
      bb.experimental_serverAccess.recheck();
      bb.realtime.publish(BASTION_CHANGED, { ready: health?.ready ?? false });
    } catch (error) {
      bb.log.warn(`could not publish a signal: ${describeError(error)}`);
    }
  }

  function explain(error: unknown): string {
    if (!isUnauthorized(error)) return describeError(error);
    return resolved?.mode === "external"
      ? OWN_TOKEN_MESSAGE
      : OTHER_BASTION_MESSAGE;
  }

  async function refreshHealth(): Promise<void> {
    if (resolved === null || resolved.bastionUrl === "") {
      health = null;
      healthError = null;
      return;
    }
    try {
      health = unwrap(await client().health.getHealth());
      healthError = null;
    } catch (error) {
      health = null;
      healthError = explain(error);
    }
  }

  async function rememberBastionUrl(url: string): Promise<void> {
    if (resolved !== null && resolved.bastionUrl === url) return;
    await store.update({ bastionUrl: url });
    await reload();
  }

  function org(): string | null {
    if (resolved === null) return null;
    const name =
      resolved.ukcOrg === ""
        ? ukcOrgFromToken(resolved.ukcToken)
        : resolved.ukcOrg;
    return name === "" ? null : name;
  }

  function metro(): string | null {
    const name = health?.metro ?? resolved?.ukcMetro ?? "";
    return name === "" || name.includes("://") ? null : name;
  }

  function consoleUrl(name: string): string | null {
    const organization = org();
    const location = metro();
    if (organization === null || location === null || name === "") return null;
    return consoleInstanceUrl(organization, location, name);
  }

  async function readStatus(): Promise<BastionStatus> {
    // Unikraft Cloud holds a request to an instance that starts until the
    // instance is up, and the page would wait with it.
    if (!isStarting()) await refreshHealth();
    return currentStatus();
  }

  function currentStatus(): BastionStatus {
    const state = status();
    const organization = org();
    return {
      mode: resolved?.mode ?? "managed",
      configured: resolved !== null,
      missing,
      message: state.kind === "ready" ? null : state.message,
      bastionUrl: resolved?.bastionUrl ?? "",
      starting: isStarting(),
      tunnelConnected,
      pendingUpdate: updateWaiting ? PENDING_UPDATE_MESSAGE : null,
      ready: health?.ready ?? false,
      version: health?.version ?? null,
      metro: health?.metro ?? null,
      org: organization,
      consoleUrl: organization === null ? null : consoleOrgUrl(organization),
      template: health === null ? null : health.template,
      counts: health === null ? null : health.sandboxes,
      error: startError ?? healthError,
    };
  }

  await reload();
  if (resolved !== null) launched = managedBastion(resolved);

  registerEnvironment(bb);
  registerMachine(bb, {
    status,
    client,
    defaults: () => ({
      vcpus: resolved?.sandbox.vcpus ?? 2,
      memoryMb: resolved?.sandbox.memoryMb ?? 4096,
    }),
  });
  registerServerAccess(bb, { status });

  async function settingsChanged(): Promise<void> {
    const previous = resolved;
    await reload();
    const changed = (...keys: (keyof ResolvedSettings)[]) =>
      keys.some((key) => previous?.[key] !== resolved?.[key]);
    if (changed("mode", "bastionUrl", "bastionToken")) restartTunnel?.();
    resumeTunnel?.();
    if (
      resolved?.mode === "managed" &&
      changed("mode", "ukcToken", "ukcMetro")
    ) {
      void runTask(setUp);
    } else {
      void sync();
    }
    void refreshHealth().then(publish);
  }

  store.onConnectionChange(() => void settingsChanged());

  async function setUp(): Promise<void> {
    if (resolved?.mode !== "managed") return;
    starting = true;
    publish();
    try {
      if (launched !== null && isElsewhere(launched)) await leave(launched);
      await start();
    } catch (error) {
      bb.log.warn(`could not start the bastion: ${describeError(error)}`);
    } finally {
      starting = false;
    }
  }

  function managedBastion(settings: ResolvedSettings): ResolvedSettings | null {
    return settings.mode === "managed" && settings.bastionUrl !== ""
      ? settings
      : null;
  }

  function isElsewhere(bastion: ResolvedSettings): boolean {
    if (resolved === null) return false;
    const orgs = [bastion, resolved].map(({ ukcToken }) =>
      ukcOrgFromToken(ukcToken),
    );
    return (
      bastion.ukcMetro !== resolved.ukcMetro ||
      (!orgs.includes("") && orgs[0] !== orgs[1])
    );
  }

  async function leave(bastion: ResolvedSettings): Promise<void> {
    try {
      const { sandboxes } = unwrap(
        await createBastionClient(bastion).sandboxes.listSandboxes(),
      );
      if (sandboxes.every(({ name }) => isTemplateSeed(name))) {
        await stopBastion({ settings: bastion });
      }
    } catch (error) {
      bb.log.warn(`could not delete the old bastion: ${describeError(error)}`);
    }
    await forgetBastion();
  }

  async function forgetBastion(): Promise<void> {
    launched = null;
    health = null;
    healthError = null;
    await rememberBastionUrl("");
    restartTunnel?.();
  }

  bb.background.service("tunnel", {
    async start(signal) {
      while (!signal.aborted) {
        const current = resolved;
        if (current === null || current.bastionUrl === "") {
          await wait(1_000, signal);
          continue;
        }
        const attempt = new AbortController();
        const stop = () => attempt.abort();
        restartTunnel = stop;
        signal.addEventListener("abort", stop, { once: true });
        await runTunnel({
          bastionUrl: current.bastionUrl,
          token: current.bastionToken,
          loopbackBaseUrl: bb.server.loopbackBaseUrl,
          signal: attempt.signal,
          log: {
            info: (message) => bb.log.info(message),
            warn: (message) => bb.log.warn(message),
          },
          onConnected: (connected) => {
            tunnelConnected = connected;
            if (connected) tunnelDisplaced = false;
            publish();
            if (connected) void sync();
          },
          onDisplaced: () => {
            tunnelDisplaced = true;
            tunnelDueAt = 0;
            publish();
          },
        });
        signal.removeEventListener("abort", stop);
        restartTunnel = null;
        tunnelConnected = false;
        if (signal.aborted) break;
        if (tunnelDisplaced) {
          // Stay off the bastion until a settings change or Start bastion.
          await untilRestarted(signal);
          tunnelDisplaced = false;
        } else {
          await wait(1_000, signal);
        }
      }
    },
  });

  function untilRestarted(signal: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const resume = () => {
        resumeTunnel = null;
        signal.removeEventListener("abort", resume);
        done();
      };
      resumeTunnel = resume;
      signal.addEventListener("abort", resume, { once: true });
    });
  }

  bb.background.schedule("refresh-bastion-health", "* * * * *", async () => {
    await reload();
    if (updateWaiting) await sync();
    await refreshHealth();
    publish();
  });

  bb.background.schedule("update-sandbox-rom", "*/5 * * * *", async () => {
    await reload();
    await sync();
  });

  function runTask<T>(task: () => Promise<T>): Promise<T> {
    const result = lastTask.then(task);
    lastTask = result.catch(() => {});
    return result;
  }

  function sync(): Promise<void> {
    return runTask(syncOnce);
  }

  async function syncOnce(): Promise<void> {
    // Two bb servers that share a bastion can have different settings and bb
    // versions. Without the tunnel check, each one restarts it with its own.
    if (resolved === null || !tunnelConnected) return;
    try {
      const result = await syncBastion({
        settings: resolved,
        report: (text) => {
          bb.log.info(text);
          starting = true;
          publish();
        },
      });
      updateWaiting = result === "waiting";
    } catch (error) {
      bb.log.warn(`could not update the bastion: ${describeError(error)}`);
    }
    if (starting) tunnelDueAt = Date.now() + TUNNEL_GRACE_MS;
    starting = false;
    publish();
  }

  async function start(): Promise<{ url: string; created: boolean }> {
    if (resolved === null) throw new Error(describeMissing(missing));
    const settings = resolved;
    starting = true;
    startError = null;
    publish();
    try {
      const { url, created } = await startBastion({
        settings,
        report: (text) => bb.log.info(text),
      });
      launched = managedBastion({ ...settings, bastionUrl: url }) ?? launched;
      await rememberBastionUrl(url);
      tunnelDueAt = Date.now() + TUNNEL_GRACE_MS;
      restartTunnel?.();
      resumeTunnel?.();
      return { url, created };
    } catch (error) {
      startError = explain(error);
      throw new Error(startError);
    } finally {
      starting = false;
      await refreshHealth();
      publish();
    }
  }

  async function stop(): Promise<{ deleted: boolean }> {
    if (resolved === null) throw new Error(describeMissing(missing));
    const result = await stopBastion({
      settings: resolved,
      report: (text) => bb.log.info(text),
    });
    if (resolved.mode === "managed") await forgetBastion();
    updateWaiting = false;
    tunnelDueAt = 0;
    startError = null;
    publish();
    return result;
  }

  async function listSandboxes(): Promise<SandboxView[]> {
    const data = unwrap(await client().sandboxes.listSandboxes());
    return data.sandboxes
      .filter(({ name }) => !isTemplateSeed(name))
      .map(toSandboxView);
  }

  async function readSandbox(threadId: string): Promise<SandboxView | null> {
    try {
      const data = unwrap(await client().sandboxes.getSandbox(threadId));
      return toSandboxView(data);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async function deleteAllSandboxes(): Promise<string[]> {
    const data = unwrap(await client().sandboxes.deleteAllSandboxes());
    publish();
    return data.deleted;
  }

  async function warmTemplate(force: boolean): Promise<{
    key: string;
    state: string;
  }> {
    const data = unwrap(
      await client().template.warmTemplate({ body: force ? { force } : {} }),
    );
    await refreshHealth();
    publish();
    return { key: data.key, state: data.state };
  }

  function readSettings(): SettingsView {
    return { ...store.settings(), builtInImage: DEFAULT_IMAGE };
  }

  async function updateSettings(patch: SettingsPatch): Promise<SettingsView> {
    await store.update(patch);
    await settingsChanged();
    return readSettings();
  }

  bb.rpc.register(rpcContract, {
    "bastion.status": () => readStatus(),
    "bastion.start": () => runTask(start),
    "bastion.stop": () => runTask(stop),
    "sandboxes.list": async () => ({ sandboxes: await listSandboxes() }),
    "sandboxes.get": async ({ threadId }) => {
      const sandbox = await readSandbox(threadId);
      return {
        sandbox,
        consoleUrl: sandbox === null ? null : consoleUrl(sandbox.name),
      };
    },
    "sandboxes.deleteAll": async () => ({ deleted: await deleteAllSandboxes() }),
    "template.warm": ({ force }) => warmTemplate(force ?? false),
    "settings.read": () => readSettings(),
    "settings.update": (patch) => updateSettings(patch),
  });

  function formatStatus(view: BastionStatus): string {
    const lines = [
      `mode          ${view.mode}`,
      `configured    ${view.configured ? "yes" : `no (${view.missing.join(", ")})`}`,
      `bastion       ${view.bastionUrl === "" ? "not started" : view.bastionUrl}`,
      `ready         ${view.ready ? "yes" : "no"}`,
      `tunnel        ${view.tunnelConnected ? "connected" : "disconnected"}`,
    ];
    if (view.version !== null) lines.push(`version       ${view.version}`);
    if (view.metro !== null) lines.push(`metro         ${view.metro}`);
    if (view.org !== null) lines.push(`org           ${view.org}`);
    if (view.template !== null) {
      lines.push(`template      ${view.template.state} (${view.template.key})`);
    }
    if (view.counts !== null) {
      lines.push(
        `sandboxes     ${view.counts.total} total, ${view.counts.running} running, ${view.counts.standby} standby`,
      );
    }
    if (view.pendingUpdate !== null) {
      lines.push(`update        ${view.pendingUpdate}`);
    }
    if (view.message !== null) lines.push(`note          ${view.message}`);
    if (view.error !== null) lines.push(`error         ${view.error}`);
    return lines.join("\n");
  }

  function formatSandboxes(sandboxes: SandboxView[]): string {
    if (sandboxes.length === 0) return "No sandboxes.";
    return sandboxes
      .map((sandbox) => {
        const line = `${sandbox.state.padEnd(9)} ${sandbox.name}  ${sandbox.vcpus} vCPU  ${sandbox.memoryMb} MiB  ${sandbox.id}`;
        if (sandbox.services.length === 0) return line;
        const urls = sandbox.services
          .map((service) => `  ${service.url}`)
          .join("\n");
        return `${line}\n${urls}`;
      })
      .join("\n");
  }

  function parseSetting(key: string, value: string): SettingsPatch {
    if (key === "bastionToken") return { bastionToken: value };
    const known = SETTING_KEYS.find((name) => name === key);
    if (known === undefined) {
      throw new PluginCliError(`There is no setting with the name ${key}.`, {
        hint: `Use one of these: ${[...SETTING_KEYS, "bastionToken"].join(", ")}.`,
      });
    }
    if (typeof store.settings()[known] === "string") return { [known]: value };
    try {
      return { [known]: JSON.parse(value) };
    } catch {
      throw new PluginCliError(`The value of ${key} must be JSON.`, {
        hint: `Run \`bb unikraft-cloud settings show\` to see the value that it has now.`,
      });
    }
  }

  function formatSettings(): string {
    return Object.entries(store.settings())
      .map(
        ([key, value]) =>
          `${key.padEnd(13)} ${typeof value === "string" ? value : JSON.stringify(value)}`,
      )
      .join("\n");
  }

  async function addImage(image: SandboxImage, makeDefault: boolean) {
    const { images, defaultImage } = store.settings();
    const old = images.find(({ name }) => sameName(name, image.name));
    const isDefault = makeDefault || old?.name === defaultImage;
    await updateSettings({
      images:
        old === undefined
          ? [...images, image]
          : images.map((entry) => (entry === old ? image : entry)),
      ...(isDefault ? { defaultImage: image.name } : {}),
    });
    return { ...image, isDefault };
  }

  const jsonOption = {
    json: { type: "boolean", description: "Print the result as JSON" },
  } as const;

  function reply(json: boolean, value: unknown, text: string) {
    return { exitCode: 0, stdout: json ? JSON.stringify(value) : text };
  }

  async function guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PluginCliError) throw error;
      throw new PluginCliError(describeError(error));
    }
  }

  async function deleteEverySandbox(json: boolean) {
    const deleted = await deleteAllSandboxes();
    return reply(
      json,
      { deleted },
      deleted.length === 0
        ? "No sandboxes to delete."
        : `Deleted ${deleted.length} sandbox(es).`,
    );
  }

  bb.cli.register(
    defineCli({
      name: "unikraft-cloud",
      summary: "Inspect and control the Unikraft Cloud bastion and its sandboxes",
      commands: {
        status: cliCommand({
          summary: "Show the bastion's configuration and health",
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () => {
              const view = await readStatus();
              return reply(options.json, view, formatStatus(view));
            }),
        }),
        "settings show": cliCommand({
          summary: "Show the settings of the sandboxes and the bastion",
          aliases: ["settings"],
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () =>
              reply(options.json, store.settings(), formatSettings()),
            ),
        }),
        "settings set": cliCommand({
          summary: "Change one setting",
          options: jsonOption,
          positionals: [
            {
              name: "key",
              description: "A name that `settings show` prints, or bastionToken",
              required: true,
            },
            {
              name: "value",
              description: "Text, or JSON for a number, a list or an object",
              required: true,
            },
          ],
          run: ({ options, positionals }) =>
            guarded(async () => {
              const { key, value } = positionals;
              await updateSettings(parseSetting(key, value));
              return reply(options.json, store.settings(), `Saved ${key}.`);
            }),
        }),
        "bastion start": cliCommand({
          summary: "Start the bastion",
          aliases: ["start"],
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () => {
              const result = await runTask(start);
              return reply(
                options.json,
                result,
                `Bastion ${result.created ? "created" : "reused"} at ${result.url}.`,
              );
            }),
        }),
        "bastion stop": cliCommand({
          summary: "Stop the bastion, leaving sandboxes in standby",
          aliases: ["stop"],
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () => {
              const result = await runTask(stop);
              return reply(
                options.json,
                result,
                result.deleted ? "Bastion deleted." : "No bastion to delete.",
              );
            }),
        }),
        "sandbox list": cliCommand({
          summary: "List the sandboxes the bastion manages",
          aliases: ["sandboxes"],
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () => {
              const sandboxes = await listSandboxes();
              return reply(options.json, sandboxes, formatSandboxes(sandboxes));
            }),
        }),
        "sandbox show": cliCommand({
          summary: "Show the sandbox serving one thread",
          options: jsonOption,
          positionals: [
            {
              name: "thread-id",
              description: "The thread the sandbox serves",
              required: true,
            },
          ],
          run: ({ options, positionals }) =>
            guarded(async () => {
              const threadId = positionals["thread-id"];
              const sandbox = await readSandbox(threadId);
              if (sandbox === null) {
                throw new PluginCliError(`No sandbox serves thread ${threadId}.`);
              }
              const url = consoleUrl(sandbox.name);
              return reply(
                options.json,
                { ...sandbox, consoleUrl: url },
                url === null
                  ? formatSandboxes([sandbox])
                  : `${formatSandboxes([sandbox])}\n${url}`,
              );
            }),
        }),
        "sandbox delete-all": cliCommand({
          summary: "Delete every sandbox and its filesystem",
          options: {
            ...jsonOption,
            yes: {
              type: "boolean",
              description: "Confirm that every sandbox and its filesystem go",
            },
          },
          run: ({ options }) =>
            guarded(async () => {
              if (!options.yes) {
                throw new PluginCliError(
                  "This deletes every sandbox and its filesystem, including the sandboxes of live threads, and you cannot undo it.",
                  { hint: "Add --yes to confirm." },
                );
              }
              return deleteEverySandbox(options.json);
            }),
        }),
        // The old spelling never asked for --yes. It stays a hidden command
        // without the check for one release, so scripts that call it keep
        // working.
        "delete-sandboxes": cliCommand({
          summary: "Delete every sandbox and its filesystem",
          hidden: true,
          options: jsonOption,
          run: ({ options }) =>
            guarded(() => deleteEverySandbox(options.json)),
        }),
        "image guide": cliCommand({
          summary: "Show how to make your own sandbox image from a Dockerfile",
          aliases: ["image", "images"],
          options: jsonOption,
          run: ({ options }) =>
            guarded(async () => {
              const guide = formatImageGuide((await readStatus()).org);
              return reply(options.json, { guide }, guide);
            }),
        }),
        "image dockerfile": cliCommand({
          summary: "Print a Dockerfile to start your own sandbox image from",
          options: jsonOption,
          run: async ({ options }) =>
            reply(
              options.json,
              { dockerfile: STARTER_DOCKERFILE },
              STARTER_DOCKERFILE,
            ),
        }),
        "image add": cliCommand({
          summary: "Add an image to the new-thread menu, or change one",
          options: {
            ...jsonOption,
            default: {
              type: "boolean",
              description: "Use this image for each new thread",
            },
          },
          positionals: [
            {
              name: "name",
              description:
                "The name in the menu. A name that is there already gets the new image",
              required: true,
            },
            {
              name: "image",
              description:
                "The published image, such as index.unikraft.io/acme/bb-sandbox:v1",
              required: true,
            },
          ],
          run: ({ options, positionals }) =>
            guarded(async () => {
              const { name, image } = positionals;
              const saved = await addImage(
                { name, reference: image },
                options.default,
              );
              return reply(
                options.json,
                saved,
                saved.isDefault
                  ? `Saved ${name}. New threads use it.`
                  : `Saved ${name}. Select it in the new-thread menu.`,
              );
            }),
        }),
        "template warm": cliCommand({
          summary: "Build the sandbox template ahead of the first thread",
          aliases: ["warm"],
          options: {
            ...jsonOption,
            force: {
              type: "boolean",
              description: "Build the template again, even when it is ready",
            },
          },
          run: ({ options }) =>
            guarded(async () => {
              const template = await warmTemplate(options.force);
              return reply(
                options.json,
                template,
                `Template ${template.key} is ${template.state}.`,
              );
            }),
        }),
      },
    }),
  );

  if (store.formIsOld) {
    bb.background.service("reload-settings-form", {
      // bb waits for this service before it reloads the plugin, so the service
      // must not wait for the reload.
      async start() {
        bb.sdk.plugins
          .reload({ pluginId: bb.pluginId })
          .catch((error: unknown) =>
            console.warn(`unikraft-cloud: ${describeError(error)}`),
          );
      },
    });
  }

  void refreshHealth().then(publish);

  bb.onDispose(() => {
    restartTunnel?.();
    bb.log.info("disposed");
  });
}
