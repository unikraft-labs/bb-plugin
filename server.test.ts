import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createFakePluginHost,
  makeHostResponse,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { BASTION_INSTANCE_NAME } from "./bastion/lifecycle";
import { TUNNEL_SUBPROTOCOL } from "./tunnel/mux";
import plugin, {
  DISPLACED_MESSAGE,
  type BastionStatus,
  type SandboxView,
  type SettingsView,
} from "./server";

const TOKEN = "bastion-token";

const SANDBOX = {
  id: "thread-1",
  name: "bbx-thread-1",
  instance_uuid: "instance-uuid",
  private_fqdn: "bbx-thread-1.internal",
  state: "running",
  vcpus: 1,
  memory_mb: 4096,
  fqdn: "bbx-thread-1.fra.unikraft.app",
  services: [{ port: 8080, url: "https://bbx-thread-1.fra.unikraft.app:8080" }],
  created_at: "2026-01-01T00:00:00Z",
};

interface Bastion {
  url: string;
  version: string;
  requests: string[];
  tunnels: WebSocket[];
  stop: () => Promise<void>;
}

function envelope(data: unknown): string {
  return JSON.stringify({ status: "success", op_time_us: 1, data });
}

async function startBastion(): Promise<Bastion> {
  const requests: string[] = [];
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? "";
    requests.push(`${request.method} ${path}`);
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401).end("unauthorized");
      return;
    }
    response.setHeader("content-type", "application/json");
    if (path === "/v1/health") {
      response.end(
        envelope({
          ready: true,
          version: bastion.version,
          metro: "fra",
          template: { key: "key-1", state: "ready" },
          sandboxes: { total: 1, standby: 0, running: 1 },
        }),
      );
      return;
    }
    if (path === "/v1/sandboxes" && request.method === "GET") {
      const sandboxes = [
        SANDBOX,
        { ...SANDBOX, id: "thr-2", name: "bbx-thr-2" },
        { ...SANDBOX, id: "tpl-key-1", name: "bbx-tpl-key-1" },
      ];
      response.end(envelope({ sandboxes }));
      return;
    }
    if (path === "/v1/sandboxes" && request.method === "POST") {
      response.end(envelope(SANDBOX));
      return;
    }
    if (path === "/v1/sandboxes/thread-1" && request.method === "GET") {
      response.end(envelope(SANDBOX));
      return;
    }
    if (path === "/v1/sandboxes" && request.method === "DELETE") {
      response.end(envelope({ deleted: ["thread-1"] }));
      return;
    }
    if (path.endsWith("/bootstrap")) {
      response.end(envelope({ host_id: "host-abc123", daemon_pid: 42 }));
      return;
    }
    if (path === "/v1/template/warm") {
      response.end(envelope({ key: "key-1", state: "ready" }));
      return;
    }
    if (request.method === "DELETE") {
      response.end(envelope({ deleted: true }));
      return;
    }
    response.writeHead(404).end(
      JSON.stringify({ status: "error", message: "not found", op_time_us: 1 }),
    );
  };
  const server = createServer(handler);
  const wss = new WebSocketServer({
    server,
    path: "/v1/tunnel",
    handleProtocols: (protocols) =>
      protocols.has(TUNNEL_SUBPROTOCOL) ? TUNNEL_SUBPROTOCOL : false,
  });
  const tunnels: WebSocket[] = [];
  wss.on("connection", (socket) => tunnels.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    version: "v99.0.0",
    requests,
    tunnels,
    stop: async () => {
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function externalSettings(url: string): Record<string, string> {
  return {
    mode: "external",
    bastionUrl: url,
    bastionToken: TOKEN,
    sandboxRom: "index.unikraft.io/plugins/bb-sandbox:0.43.1",
  };
}

let bastion: Bastion;
let host: FakePluginHost | null = null;

beforeEach(async () => {
  bastion = await startBastion();
});

afterEach(async () => {
  await host?.harness.lifecycle.dispose();
  host = null;
  vi.unstubAllGlobals();
  await bastion.stop();
});

async function load(
  settings: Record<string, string> = externalSettings(bastion.url),
  extra: Parameters<typeof createFakePluginHost>[0] = {},
): Promise<FakePluginHost> {
  const created = createFakePluginHost({
    pluginId: "unikraft-cloud",
    settings,
    ...extra,
  });
  await plugin(created.bb);
  host = await created.harness.lifecycle.reload(plugin);
  return host;
}

async function connectTunnel(harness: FakePluginHost["harness"]) {
  const service = harness.behavior.runService("tunnel");
  const deadline = Date.now() + 5_000;
  let status = (await harness.behavior.callRpc(
    "bastion.status",
    null,
  )) as BastionStatus;
  while (!status.tunnelConnected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    status = (await harness.behavior.callRpc(
      "bastion.status",
      null,
    )) as BastionStatus;
  }
  expect(status.tunnelConnected).toBe(true);
  return service;
}

describe("plugin registration", () => {
  it("registers the settings, providers, rpc methods, cli and schedule", async () => {
    const { harness } = await load();
    const registrations = harness.inspection.registrations;
    expect(Object.keys(registrations.settingsDescriptors)).toContain("ukcToken");
    expect([...registrations.machineProviders.keys()]).toEqual([
      "unikraft-cloud-sandbox",
    ]);
    expect([...registrations.environmentCompositions.keys()]).toContain(
      "unikraft-cloud-sandbox",
    );
    expect([...registrations.serverAccessProviders.keys()]).toEqual([
      "unikraft-cloud",
    ]);
    expect(registrations.rpcMethods.sort()).toEqual([
      "bastion.start",
      "bastion.status",
      "bastion.stop",
      "sandboxes.deleteAll",
      "sandboxes.get",
      "sandboxes.list",
      "settings.read",
      "settings.update",
    ]);
    expect(registrations.cli?.name).toBe("unikraft-cloud");
    expect(registrations.schedules.map((entry) => entry.name)).toContain(
      "refresh-bastion-health",
    );
    expect(registrations.services.map((entry) => entry.name)).toContain("tunnel");
  });

  it("reports what a new install needs", async () => {
    const { harness } = await load({});
    const status = (await harness.behavior.callRpc(
      "bastion.status",
      null,
    )) as BastionStatus;
    expect(status.missing).toEqual(["ukcToken", "ukcMetro", "sandboxRom"]);
  });
});

describe("bastion.status", () => {
  it("reports the bastion's health", async () => {
    const { harness } = await load();
    const status = (await harness.behavior.callRpc(
      "bastion.status",
      null,
    )) as BastionStatus;
    expect(status.configured).toBe(true);
    expect(status.ready).toBe(true);
    expect(status.metro).toBe("fra");
    expect(status.template).toEqual({ key: "key-1", state: "ready" });
    expect(status.counts).toEqual({ total: 1, standby: 0, running: 1 });
  });

  it("reports what an unconfigured plugin still needs", async () => {
    const { harness } = await load({ mode: "external" });
    const status = (await harness.behavior.callRpc(
      "bastion.status",
      null,
    )) as BastionStatus;
    expect(status.configured).toBe(false);
    expect(status.missing).toContain("bastionUrl");
    expect(status.message).toContain("the URL of your bastion");
  });

  it("leaves the machine provider setup-required until it is configured", async () => {
    const { harness } = await load({ mode: "external" });
    const provider = harness.inspection.registrations.machineProviders.get(
      "unikraft-cloud-sandbox",
    );
    expect(await provider?.availability?.()).toEqual({
      status: "setup-required",
      message: expect.stringContaining("the URL of your bastion"),
    });
  });
});

describe("sandbox rpc", () => {
  it("lists sandboxes in the app's shape", async () => {
    const { harness } = await load();
    const result = (await harness.behavior.callRpc("sandboxes.list", null)) as {
      sandboxes: SandboxView[];
    };
    expect(result.sandboxes).toEqual([
      {
        id: "thread-1",
        name: "bbx-thread-1",
        instanceUuid: "instance-uuid",
        privateFqdn: "bbx-thread-1.internal",
        state: "running",
        vcpus: 1,
        memoryMb: 4096,
        fqdn: "bbx-thread-1.fra.unikraft.app",
        services: [
          { port: 8080, url: "https://bbx-thread-1.fra.unikraft.app:8080" },
        ],
        lastActivityAt: null,
        createdAt: "2026-01-01T00:00:00Z",
      },
      expect.objectContaining({ id: "thr_2", name: "bbx-thr-2" }),
    ]);
  });

  it("describes one thread's sandbox", async () => {
    const { harness } = await load();
    const result = (await harness.behavior.callRpc("sandboxes.get", {
      threadId: "thread-1",
    })) as { sandbox: SandboxView | null; consoleUrl: string | null };
    expect(result.sandbox).toMatchObject({
      name: "bbx-thread-1",
      state: "running",
    });
    expect(result.consoleUrl).toBeNull();
  });

  it("links the sandbox to the console once the organization is known", async () => {
    const { harness } = await load({
      ...externalSettings(bastion.url),
      ukcOrg: "acme",
    });
    const result = (await harness.behavior.callRpc("sandboxes.get", {
      threadId: "thread-1",
    })) as { consoleUrl: string | null };
    expect(result.consoleUrl).toBe(
      "https://console.unikraft.cloud/org/acme/instances/fra/bbx-thread-1",
    );
  });

  it("reads the organization out of the cloud token", async () => {
    const { harness } = await load({
      ...externalSettings(bastion.url),
      ukcToken: Buffer.from("robot$acme.users.kraftcloud:secret").toString(
        "base64",
      ),
    });
    const status = (await harness.behavior.callRpc(
      "bastion.status",
      null,
    )) as BastionStatus;
    expect(status.org).toBe("acme");
  });

  it("reports no sandbox for an unknown thread", async () => {
    const { harness } = await load();
    expect(
      await harness.behavior.callRpc("sandboxes.get", { threadId: "thread-2" }),
    ).toEqual({ sandbox: null, consoleUrl: null });
  });

  it("deletes every sandbox", async () => {
    const { harness } = await load();
    expect(await harness.behavior.callRpc("sandboxes.deleteAll", null)).toEqual({
      deleted: ["thread-1"],
    });
  });

  it("refuses a sandbox call before the bastion is known", async () => {
    const { harness } = await load({ mode: "external" });
    await expect(
      harness.behavior.callRpc("sandboxes.list", null),
    ).rejects.toThrow(/the URL of your bastion/u);
  });
});

describe("cli", () => {
  it("mirrors the status", async () => {
    const { harness } = await load();
    const result = await harness.behavior.runCli(["status", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout) as BastionStatus).toMatchObject({
      configured: true,
      ready: true,
    });
  });

  it("mirrors the sandbox list", async () => {
    const { harness } = await load();
    const result = await harness.behavior.runCli(["sandbox", "list"]);
    expect(result.stdout).toContain("bbx-thread-1");
  });

  it("mirrors one thread's sandbox", async () => {
    const { harness } = await load();
    const result = await harness.behavior.runCli([
      "sandbox",
      "show",
      "thread-1",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("running");
  });

  it("reports a thread without a sandbox", async () => {
    const { harness } = await load();
    const result = await harness.behavior.runCli([
      "sandbox",
      "show",
      "thread-2",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("thread-2");
  });

  it("builds the template again", async () => {
    const { harness } = await load();
    const result = await harness.behavior.runCli([
      "template",
      "warm",
      "--force",
    ]);
    expect(result.stdout).toContain("Template key-1 is ready.");
  });

  it("deletes every sandbox only with --yes", async () => {
    const { harness } = await load();
    const refused = await harness.behavior.runCli(["sandbox", "delete-all"]);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("--yes");
    expect(bastion.requests).not.toContain("DELETE /v1/sandboxes");

    const confirmed = await harness.behavior.runCli([
      "sandbox",
      "delete-all",
      "--yes",
    ]);
    expect(confirmed.exitCode).toBe(0);
    expect(bastion.requests).toContain("DELETE /v1/sandboxes");
  });

  it.each([
    [["start"], ["bastion", "start"]],
    [["stop"], ["bastion", "stop"]],
    [["sandboxes"], ["sandbox", "list"]],
    [["delete-sandboxes"], ["sandbox", "delete-all", "--yes"]],
    [["warm"], ["template", "warm"]],
    [["image"], ["image", "guide"]],
  ])("answers the short or old form %j", async (deprecated, current) => {
    const { harness } = await load();
    const answer = await harness.behavior.runCli(deprecated);
    expect(answer.exitCode).toBe(0);
    expect(answer).toEqual(await harness.behavior.runCli(current));
  });

  it("adds an image beside the others, and replaces one with the same name", async () => {
    const { harness } = await load();
    const add = (...args: string[]) =>
      harness.behavior.runCli(["image", "add", ...args]);
    await add("Web", "acme/web:v1");
    await add("Go", "acme/go:v1", "--default");
    await add("go", "acme/go:v2");
    expect(await harness.behavior.callRpc("settings.read", null)).toMatchObject({
      images: [
        { name: "Web", reference: "acme/web:v1" },
        { name: "go", reference: "acme/go:v2" },
      ],
      defaultImage: "go",
    });
  });

  it("prints usage without a command", async () => {
    const { harness } = await load();
    expect((await harness.behavior.runCli([])).stdout).toContain(
      "bb unikraft-cloud status",
    );
  });

  it("reports a failure on stderr", async () => {
    const { harness } = await load({ mode: "external" });
    const result = await harness.behavior.runCli(["sandbox", "list"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("the URL of your bastion");
  });
});

describe("machine provider", () => {
  it("creates a sandbox, checkpoints it and enrolls its host", async () => {
    const enrollment = JSON.stringify({
      hostId: "host-abc123",
      serverUrl: "http://127.0.0.1:7443",
      credential: "secret",
      expiresAt: "2026-01-01T00:00:00Z",
    });
    const output: string[] = [];
    const { harness } = await load(externalSettings(bastion.url), {
      machineBootstrap: {
        async bootstrap(request) {
          const result = await request.executor.exec({
            command: ["bb", "machine", "enroll"],
            timeoutMs: 60_000,
            signal: request.signal,
            stdin: enrollment,
            onOutput: (chunk) => output.push(chunk),
          });
          expect(result.exitCode).toBe(0);
          return { hostId: "host-abc123" };
        },
      },
    });

    const service = await connectTunnel(harness);

    const provider = harness.inspection.registrations.machineProviders.get(
      "unikraft-cloud-sandbox",
    );
    expect(await provider?.availability?.()).toEqual({ status: "available" });

    const checkpoints: unknown[] = [];
    const steps: string[] = [];
    const result = await provider?.create({
      key: "thread-1",
      attempt: 1,
      inputs: { vcpus: 2, memoryMb: 8192 },
      checkpoint: async (resource) => {
        checkpoints.push(resource);
      },
      report: {
        step: (text: string) => steps.push(text),
        log: () => {},
      },
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      status: "created",
      name: "Unikraft Cloud (thread-1)",
      resource: {
        sandboxId: "thread-1",
        instanceUuid: "instance-uuid",
        name: "bbx-thread-1",
      },
    });
    expect(checkpoints).toHaveLength(1);
    expect(steps[0]).toContain("Creating");
    expect(output.join("")).toContain("daemon pid 42");
    expect(bastion.requests).toContain("POST /v1/sandboxes/thread-1/bootstrap");

    service.controller.abort();
    await service.done;
  });

  it("removes a sandbox by its resource", async () => {
    const { harness } = await load();
    const provider = harness.inspection.registrations.machineProviders.get(
      "unikraft-cloud-sandbox",
    );
    expect(
      await provider?.remove({
        hostId: "host-1",
        resource: {
          sandboxId: "thread-1",
          instanceUuid: "instance-uuid",
          name: "bbx-thread-1",
        },
        report: { step: () => {}, log: () => {} },
        signal: new AbortController().signal,
      }),
    ).toEqual({ status: "removed" });
    expect(bastion.requests).toContain("DELETE /v1/sandboxes/thread-1");
  });

  it("treats an unknown sandbox as already removed", async () => {
    const { harness } = await load();
    const provider = harness.inspection.registrations.machineProviders.get(
      "unikraft-cloud-sandbox",
    );
    expect(
      await provider?.reconcileCleanup({
        key: "missing/sandbox",
        report: { step: () => {}, log: () => {} },
        signal: new AbortController().signal,
      }),
    ).toEqual({ status: "removed" });
  });
});

describe("server access provider", () => {
  it("grants the loopback URL to a sandbox and to no other machine", async () => {
    const { harness } = await load(externalSettings(bastion.url), {
      sdk: {
        hosts: {
          get: async ({ hostId }) => ({
            ...makeHostResponse({
              id: hostId,
              machineProviderId:
                hostId === "sandbox" ? "unikraft-cloud-sandbox" : "manual",
            }),
            connectMachineId: null,
          }),
        },
      },
    });
    const service = await connectTunnel(harness);
    const provider =
      harness.inspection.registrations.serverAccessProviders.get(
        "unikraft-cloud",
      );
    const acquire = (hostId: string) =>
      provider?.acquire({
        key: hostId,
        hostId,
        signal: new AbortController().signal,
      });

    expect(await provider?.availability()).toEqual({ status: "available" });
    expect(await acquire("sandbox")).toEqual({
      id: "sandbox",
      serverUrl: "http://127.0.0.1:7443",
    });
    expect(await acquire("laptop")).toEqual({
      status: "failed",
      message: expect.stringContaining("only for Unikraft Cloud sandboxes"),
    });

    service.controller.abort();
    await service.done;
  });
});

describe("bastion update", () => {
  it.each([
    ["external", "v0.0.0", "does not report its version"],
    ["external", "v0.0.1", "has the old version 0.0.1"],
    ["external", "v0.0.0-sha-dc86f10b2c3d", null],
    ["external", "v99.0.0", null],
    ["managed", "v0.0.1", null],
  ])("in %s mode, shows for a bastion with version %s: %s", async (mode, version, text) => {
    bastion.version = version;
    const { harness } = await load({
      ...externalSettings(bastion.url),
      mode,
      ukcToken: TOKEN,
      ukcMetro: "fra",
    });
    const status = await harness.behavior.callRpc("bastion.status", null);
    expect(status).toMatchObject({
      version,
      pendingUpdate: text === null ? null : expect.stringContaining(text),
    });
  });

  it("leaves the bastion to the bb server that has its tunnel", async () => {
    const { harness } = await load({
      ...externalSettings(bastion.url),
      mode: "managed",
      ukcToken: TOKEN,
      ukcMetro: bastion.url,
      sandboxRom: `index.unikraft.io/plugins/bb-sandbox@sha256:${"a".repeat(64)}`,
      bastionImage: `index.unikraft.io/plugins/bb-bastion@sha256:${"a".repeat(64)}`,
    });
    const lookups = () =>
      bastion.requests.filter(
        (request) => request === "GET /v1/instances?details=true",
      ).length;

    await harness.behavior.runSchedule("update-bastion");
    expect(lookups()).toBe(0);

    const service = await connectTunnel(harness);
    await vi.waitFor(() => expect(lookups()).toBe(1));
    await harness.behavior.runSchedule("update-bastion");
    expect(lookups()).toBe(2);

    await harness.behavior.callRpc("settings.update", { ttl: "24h" });
    await vi.waitFor(() => expect(lookups()).toBe(3));
    expect(bastion.tunnels).toHaveLength(1);

    service.controller.abort();
    await service.done;
  });
});

describe("settings", () => {
  const lookups = () =>
    bastion.requests.filter((request) => request.includes("/v1/instances")).length;

  async function read(harness: FakePluginHost["harness"]) {
    return (await harness.behavior.callRpc("settings.read", null)) as SettingsView;
  }

  it("moves the old settings and asks bb one time to load the short form", async () => {
    const reload = vi.fn(async () => {});
    const created = createFakePluginHost({
      pluginId: "unikraft-cloud",
      settings: { ...externalSettings(bastion.url), sandboxVcpus: 8 },
      sdk: { plugins: { reload } },
    });
    await plugin(created.bb);
    await created.harness.behavior.runService("reload-settings-form").done;
    expect(reload).toHaveBeenCalledWith({ pluginId: "unikraft-cloud" });

    host = await created.harness.lifecycle.reload(plugin);
    const { registrations } = host.harness.inspection;
    expect(Object.keys(registrations.settingsDescriptors)).toEqual([
      "ukcToken",
      "ukcMetro",
    ]);
    expect(registrations.services.map(({ name }) => name)).toEqual(["tunnel"]);
    expect(await read(host.harness)).toMatchObject({
      mode: "external",
      bastionUrl: bastion.url,
      defaultSize: "8 vCPU · 4 GiB",
    });
    expect(JSON.stringify(await read(host.harness))).not.toContain(TOKEN);
    const status = await host.harness.behavior.callRpc("bastion.status", null);
    expect(status).toMatchObject({ ready: true });
  });

  it("saves a change, and keeps the old value when it refuses one", async () => {
    const { harness } = await load();
    await harness.behavior.callRpc("settings.update", { defaultSize: "Small" });
    await expect(
      harness.behavior.callRpc("settings.update", { ttl: "7d" }),
    ).rejects.toThrow("Enter a duration");
    host = await harness.lifecycle.reload(plugin);
    expect(await read(host.harness)).toMatchObject({
      defaultSize: "Small",
      ttl: "168h",
    });
  });

  it("starts the bastion when the person saves a token, and shows a failure", async () => {
    const { harness } = await load({
      ukcMetro: bastion.url,
      sandboxRom: "example/rom:1",
    });
    await harness.behavior.callRpc("settings.update", { defaultSize: "Small" });
    expect(lookups()).toBe(0);

    await harness.behavior.setSettings({ ukcToken: TOKEN });
    await vi.waitFor(async () => {
      const status = await harness.behavior.callRpc("bastion.status", null);
      expect(status).toMatchObject({ starting: false, error: "not found" });
    });
    expect(lookups()).toBe(1);

    await harness.behavior.callRpc("settings.update", { defaultSize: "Large" });
    expect(lookups()).toBe(1);
  });

  it("deletes the bastion of a metro that the person leaves while it starts", async () => {
    const running = new Set<string>();
    let finishDallas = () => {};
    const dallasIsUp = new Promise<void>((resolve) => {
      finishDallas = resolve;
    });
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const { hostname, pathname } = new URL(request.url);
      const metro = hostname.includes("dal") ? "dal" : "fra";
      if (pathname === "/v1/instances") {
        if (request.method === "POST") running.add(metro);
        if (request.method === "DELETE") running.delete(metro);
        const instance = {
          uuid: metro,
          name: BASTION_INSTANCE_NAME,
          state: "running",
          service_group: { domains: [{ fqdn: `${metro}.example.com` }] },
        };
        const instances = running.has(metro) ? [instance] : [];
        return new Response(envelope({ instances }));
      }
      if (pathname === "/v1/health" && metro === "dal") await dallasIsUp;
      return new Response(envelope({ ready: true, sandboxes: [] }), {
        headers: { "content-type": "application/json" },
      });
    });
    const { harness } = await load({
      ukcToken: TOKEN,
      ukcMetro: "fra",
      sandboxRom: `index.unikraft.io/plugins/bb-sandbox@sha256:${"a".repeat(64)}`,
    });

    await harness.behavior.setSettings({ ukcMetro: "dal" });
    await vi.waitFor(() => expect([...running]).toEqual(["dal"]));
    await harness.behavior.setSettings({ ukcMetro: "fra" });
    finishDallas();

    await vi.waitFor(() => expect([...running]).toEqual(["fra"]));
  });

  it("forgets an external bastion and its token in managed mode", async () => {
    const { harness } = await load();
    const view = await harness.behavior.callRpc("settings.update", {
      mode: "managed",
    });
    expect(view).toMatchObject({ mode: "managed", bastionUrl: "" });
    await harness.behavior.callRpc("settings.update", {
      mode: "external",
      bastionUrl: bastion.url,
    });
    const status = await harness.behavior.callRpc("bastion.status", null);
    expect(status).toMatchObject({
      ready: false,
      error: expect.stringContaining("Your bastion refused the token."),
    });
  });

  it.each([
    ["defaultSize", "Small", { defaultSize: "Small" }],
    ["cooldownMs", "9000", { cooldownMs: 9000 }],
    ["env", '{"A":"1"}', { env: { A: "1" } }],
  ])("changes %s from the command line", async (key, value, expected) => {
    const { harness } = await load();
    const result = await harness.behavior.runCli(["settings", "set", key, value]);
    expect(result.exitCode).toBe(0);
    expect(await read(harness)).toMatchObject(expected);
  });

  it.each([
    ["nope", "1", "There is no setting with the name nope."],
    ["env", "A=1", "The value of env must be JSON."],
    ["ttl", "7d", "Enter a duration"],
  ])("explains why it refuses %s %s", async (key, value, message) => {
    const { harness } = await load();
    const result = await harness.behavior.runCli(["settings", "set", key, value]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(message);
  });
});

describe("tunnel", () => {
  async function statusUntil(
    harness: FakePluginHost["harness"],
    done: (status: BastionStatus) => boolean,
  ): Promise<BastionStatus> {
    const deadline = Date.now() + 5_000;
    let status = (await harness.behavior.callRpc("bastion.status", null)) as BastionStatus;
    while (!done(status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      status = (await harness.behavior.callRpc("bastion.status", null)) as BastionStatus;
    }
    return status;
  }

  it("does not take the tunnel back from another bb server", async () => {
    const { harness } = await load();
    const service = harness.behavior.runService("tunnel");
    expect((await statusUntil(harness, (s) => s.tunnelConnected)).tunnelConnected).toBe(true);

    bastion.tunnels[0]?.close(4000, "replaced");
    const displaced = await statusUntil(harness, (s) => s.message === DISPLACED_MESSAGE);
    expect(displaced.tunnelConnected).toBe(false);
    expect(displaced.message).toBe(DISPLACED_MESSAGE);

    // Stop leaves it off too; wait past the 1 s reconnect delay.
    await harness.behavior.callRpc("bastion.stop", null);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(bastion.tunnels).toHaveLength(1);

    await harness.behavior.callRpc("bastion.start", null);
    const back = await statusUntil(harness, (s) => s.tunnelConnected);
    expect(back.tunnelConnected).toBe(true);
    expect(back.message).toBeNull();
    expect(bastion.tunnels).toHaveLength(2);

    service.controller.abort();
    await service.done;
  });
});
