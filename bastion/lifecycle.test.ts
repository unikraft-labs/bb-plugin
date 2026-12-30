import { describe, expect, it } from "vitest";
import type { ResolvedSettings } from "../configuration";
import {
  BASTION_INSTANCE_NAME,
  buildCreateRequest,
  findBastionInstance,
  renderBastionConfig,
  startBastion,
  stopBastion,
  consoleInstanceUrl,
  syncBastion,
  type SyncResult,
  ukcBaseUrl,
  ukcOrgFromToken,
} from "./lifecycle";

const ROM = "index.unikraft.io/plugins/bb-sandbox:0.43.1";
const DIGEST = `sha256:${"a".repeat(64)}`;
const PINNED_ROM = `index.unikraft.io/plugins/bb-sandbox@${DIGEST}`;
const OLD_ROM = "index.unikraft.io/plugins/bb-sandbox@sha256:b";
const IMAGE = "index.unikraft.io/plugins/bb-bastion:latest";
const PINNED_IMAGE = `index.unikraft.io/plugins/bb-bastion@${DIGEST}`;
const OLD_IMAGE = "index.unikraft.io/plugins/bb-bastion@sha256:b";
const MANIFESTS = [
  "https://index.unikraft.io/v2/plugins/bb-sandbox/manifests/0.43.1",
  "https://index.unikraft.io/v2/plugins/bb-bastion/manifests/latest",
];

function settings(overrides: Partial<ResolvedSettings> = {}): ResolvedSettings {
  return {
    mode: "managed",
    ukcToken: "ukc-token",
    ukcMetro: "fra",
    ukcOrg: "",
    bastionUrl: "",
    bastionToken: "bastion-token",
    bastionImage: IMAGE,
    sandbox: {
      image: "debian:latest",
      rom: ROM,
      vcpus: 1,
      memoryMb: 4096,
      extraEnv: {},
      prepare: [],
      cooldownMs: 5000,
      ttl: "168h",
    },
    ...overrides,
  };
}

interface Call {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function router(
  routes: (call: Call) => Response | undefined,
  calls: Call[] = [],
) {
  return async (url: string, init?: RequestInit) => {
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const response = routes(call);
    if (response === undefined) {
      return new Response(JSON.stringify({ status: "error", message: `no route for ${call.method} ${url}` }), { status: 404 });
    }
    return response;
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const INSTANCE = {
  uuid: "instance-uuid",
  name: BASTION_INSTANCE_NAME,
  state: "running",
  service_group: { domains: [{ fqdn: "bb-bastion-abc.fra0.unikraft.app." }] },
};

const HEALTH = json({
  status: "success",
  op_time_us: 1,
  data: {
    ready: true,
    version: "0.1.0",
    metro: "fra",
    template: { key: "k", state: "ready" },
    sandboxes: { total: 0, standby: 0, running: 0 },
  },
});


function manifest(): Response {
  return new Response(null, {
    status: 200,
    headers: { "docker-content-digest": DIGEST },
  });
}

describe("ukcBaseUrl", () => {
  it("builds the metro endpoint", () => {
    expect(ukcBaseUrl("fra")).toBe("https://api.fra.unikraft.cloud");
  });

  it("passes an explicit endpoint through", () => {
    expect(ukcBaseUrl("http://localhost:8080/")).toBe("http://localhost:8080");
  });
});

describe("renderBastionConfig", () => {
  it("renders the keys the bastion reads and no secrets", () => {
    const yaml = renderBastionConfig(
      settings({
        sandbox: { ...settings().sandbox, extraEnv: { HTTP_PROXY: "http://p:3128" } },
      }),
    );
    expect(yaml).toContain('  metro: "fra"');
    expect(yaml).toContain('  image: "debian:latest"');
    expect(yaml).toContain("  memory_mb: 4096");
    expect(yaml).toContain("  listen_port: 7443");
    expect(yaml).toContain("    cooldown_ms: 5000");
    expect(yaml).toContain('    HTTP_PROXY: "http://p:3128"');
    expect(yaml).toContain("  enabled: true");
    expect(yaml).not.toContain("ukc-token");
    expect(yaml).not.toContain("bastion-token");
  });

  it("renders an empty environment as an empty map", () => {
    expect(renderBastionConfig(settings())).toContain("  extra_env:\n    {}");
  });

  it("renders the prepare commands as a list", () => {
    const yaml = renderBastionConfig(
      settings({
        sandbox: {
          ...settings().sandbox,
          prepare: ["curl -fsSL https://claude.ai/install.sh | bash", "echo ok"],
        },
      }),
    );
    expect(yaml).toContain(
      '  prepare:\n    - "curl -fsSL https://claude.ai/install.sh | bash"\n    - "echo ok"\n  prepare_timeout: "5m"\n',
    );
  });

  it("renders no prepare commands as an empty list", () => {
    expect(renderBastionConfig(settings())).toContain(
      '  prepare: []\n  prepare_timeout: "5m"\n',
    );
  });
});

describe("buildCreateRequest", () => {
  it("carries the credentials in the environment and the config in an inline ROM", () => {
    const request = buildCreateRequest(settings()) as Record<string, any>;
    expect(request.name).toBe(BASTION_INSTANCE_NAME);
    expect(request.restart_policy).toBe("always");
    expect(request.env).toEqual({
      UKC_TOKEN: "ukc-token",
      UKC_METRO: "fra",
      BASTION_TOKEN: "bastion-token",
      BB_BASTION_SANDBOX_ROM: ROM,
      BB_PLUGIN_BASTION_IMAGE: IMAGE,
      BB_PLUGIN_CONFIG_HASH: expect.stringMatching(/^[0-9a-f]{64}$/u),
    });
    expect(request.service_group.services[0]).toEqual({
      port: 443,
      destination_port: 8080,
      handlers: ["tls", "http"],
    });
    expect(request.roms[0].at).toBe("/etc/bb-bastion");
    expect(request.roms[0].files[0].path).toBe("config.yaml");
    expect(request.roms[0].files[0].encoding).toBe("text");
    expect(String(request.roms[0].files[0].data)).toContain("sandbox:");
  });
});

describe("findBastionInstance", () => {
  it("returns the instance and its URL", async () => {
    const fetchImpl = router((call) =>
      call.url.startsWith("https://api.fra.unikraft.cloud/v1/instances?")
        ? json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } })
        : undefined,
    );
    const found = await findBastionInstance({ settings: settings(), fetch: fetchImpl });
    expect(found).toEqual({
      uuid: "instance-uuid",
      name: BASTION_INSTANCE_NAME,
      state: "running",
      url: "https://bb-bastion-abc.fra0.unikraft.app",
      env: {},
    });
  });

  it("ignores a deleted instance", async () => {
    const fetchImpl = router(() =>
      json({
        status: "success",
        op_time_us: 1,
        data: { instances: [{ ...INSTANCE, state: "deleted" }] },
      }),
    );
    expect(
      await findBastionInstance({ settings: settings(), fetch: fetchImpl }),
    ).toBeNull();
  });
});

describe("startBastion", () => {
  it("creates the instance, waits for health and warms the template", async () => {
    const calls: Call[] = [];
    let listed = false;
    const fetchImpl = router((call) => {
      if (call.url.includes("/v1/instances?details")) {
        const body = { status: "success", op_time_us: 1, data: { instances: listed ? [INSTANCE] : [] } };
        listed = true;
        return json(body);
      }
      if (MANIFESTS.includes(call.url)) return manifest();
      if (call.url.endsWith("/v1/instances") && call.method === "POST") {
        return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
      }
      if (call.url.endsWith("/v1/health")) return HEALTH.clone();
      if (call.url.endsWith("/v1/template/warm")) {
        return json({ status: "success", op_time_us: 1, data: { key: "k", state: "ready" } });
      }
      return undefined;
    }, calls);

    const result = await startBastion({
      settings: settings(),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    expect(result).toEqual({
      uuid: "instance-uuid",
      url: "https://bb-bastion-abc.fra0.unikraft.app",
      created: true,
    });
    const paths = calls.map((call) => `${call.method} ${call.url}`);
    const create = calls.find((call) => call.url.endsWith("/v1/instances"));
    expect(create?.method).toBe("POST");
    expect(create?.body).toMatchObject({
      image: PINNED_IMAGE,
      env: { BB_BASTION_SANDBOX_ROM: PINNED_ROM },
    });
    expect(paths).toContain(
      "POST https://bb-bastion-abc.fra0.unikraft.app/v1/template/warm",
    );
  });

  it("reuses an existing instance", async () => {
    const calls: Call[] = [];
    const fetchImpl = router((call) => {
      if (call.url.includes("/v1/instances?details")) {
        return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
      }
      if (call.url.endsWith("/v1/health")) return HEALTH.clone();
      if (call.url.endsWith("/v1/template/warm")) {
        return json({ status: "success", op_time_us: 1, data: { key: "k", state: "ready" } });
      }
      return undefined;
    }, calls);
    const result = await startBastion({
      settings: settings(),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    expect(result.created).toBe(false);
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/v1/instances"))).toBe(false);
  });

  it("starts an instance that is stopped", async () => {
    const calls: Call[] = [];
    const fetchImpl = router((call) => {
      if (call.url.includes("/v1/instances?details")) {
        return json({ status: "success", op_time_us: 1, data: { instances: [{ ...INSTANCE, state: "stopped" }] } });
      }
      if (call.url.endsWith("/v1/health")) return HEALTH.clone();
      return json({ status: "success", op_time_us: 1, data: {} });
    }, calls);
    await startBastion({
      settings: settings(),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    const start = calls.find((call) => call.url.endsWith("/v1/instances/start"));
    expect(start?.method).toBe("PUT");
    expect(start?.body).toEqual([{ uuid: "instance-uuid" }]);
  });

  it("creates the bastion with the plain tags when the registry fails", async () => {
    const calls: Call[] = [];
    const fetchImpl = router((call) => {
      if (MANIFESTS.includes(call.url)) return new Response(null, { status: 500 });
      if (call.url.includes("/v1/instances?details")) {
        return json({ status: "success", op_time_us: 1, data: { instances: [] } });
      }
      if (call.url.endsWith("/v1/health")) return HEALTH.clone();
      return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
    }, calls);
    await startBastion({
      settings: settings(),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    const create = calls.find((call) => call.url.endsWith("/v1/instances"));
    expect(create?.body).toMatchObject({
      image: IMAGE,
      env: { BB_BASTION_SANDBOX_ROM: ROM },
    });
  });

  it("retries health until the bastion answers", async () => {
    let attempts = 0;
    const fetchImpl = router((call) => {
      if (call.url.includes("/v1/instances?details")) {
        return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
      }
      if (call.url.endsWith("/v1/health")) {
        attempts += 1;
        return attempts < 3 ? new Response("", { status: 502 }) : HEALTH.clone();
      }
      return json({ status: "success", op_time_us: 1, data: { key: "k", state: "ready" } });
    });
    await startBastion({
      settings: settings(),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    expect(attempts).toBe(3);
  });

  it("does not wait for a bastion that refuses the token", async () => {
    let attempts = 0;
    const fetch = router((call) => {
      if (call.url.endsWith("/v1/health")) {
        attempts += 1;
        return new Response("unauthorized", { status: 401 });
      }
      return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
    });
    await expect(
      startBastion({ settings: settings(), fetch, sleep: async () => {} }),
    ).rejects.toThrow("HTTP 401");
    expect(attempts).toBe(1);
  });

  it("says what to do when Unikraft Cloud refuses the token", async () => {
    const fetch = async () =>
      json({ status: "error", errors: [{ status: 401 }] }, 401);
    await expect(startBastion({ settings: settings(), fetch })).rejects.toThrow(
      "Unikraft Cloud refused the token. Make a new one",
    );
  });

  it("creates nothing in external mode", async () => {
    const calls: Call[] = [];
    const fetchImpl = router(
      (call) => (call.url.endsWith("/v1/health") ? HEALTH.clone() : undefined),
      calls,
    );
    const result = await startBastion({
      settings: settings({ mode: "external", bastionUrl: "https://bastion.example" }),
      fetch: fetchImpl,
      sleep: async () => {},
    });
    expect(result).toEqual({
      uuid: "",
      url: "https://bastion.example",
      created: false,
    });
    expect(calls).toHaveLength(1);
  });
});

describe("syncBastion", () => {
  interface Scene {
    settings?: Partial<ResolvedSettings>;
    env?: Record<string, string>;
    published?: boolean;
    sandboxes?: { name: string; state: string }[];
    instances?: unknown[];
  }

  const sandbox = (state: string) => ({ name: "bbx-thr-1", state });

  function withRom(rom: string): ResolvedSettings {
    return settings({
      bastionImage: PINNED_IMAGE,
      sandbox: { ...settings().sandbox, rom },
    });
  }

  function withTtl(rom: string): ResolvedSettings {
    return settings({
      bastionImage: PINNED_IMAGE,
      sandbox: { ...settings().sandbox, rom, ttl: "24h" },
    });
  }

  function envOf(current: ResolvedSettings): Record<string, string> {
    return buildCreateRequest(current).env as Record<string, string>;
  }

  function platform(scene: Scene, calls: Call[]) {
    let env = scene.env ?? envOf(withRom(PINNED_ROM));
    let patched = env;
    return router((call) => {
      if (MANIFESTS.includes(call.url)) {
        return scene.published === false
          ? new Response(null, { status: 404 })
          : manifest();
      }
      if (call.url.includes("/v1/instances?details")) {
        return json({
          status: "success",
          op_time_us: 1,
          data: { instances: scene.instances ?? [{ ...INSTANCE, env }] },
        });
      }
      if (call.method === "PATCH") {
        const change = (
          call.body as { prop: string; value: Record<string, string> }[]
        ).find(({ prop }) => prop === "env");
        patched = { ...env, ...change?.value };
      }
      if (call.url.endsWith("/v1/instances/stop")) env = patched;
      if (call.url.endsWith("/v1/health")) return HEALTH.clone();
      if (call.url.endsWith("/v1/sandboxes")) {
        const sandboxes = scene.sandboxes ?? [];
        return json({ status: "success", op_time_us: 1, data: { sandboxes } });
      }
      return json({ status: "success", op_time_us: 1, data: {} });
    }, calls);
  }

  async function sync(scene: Scene) {
    const calls: Call[] = [];
    const result = await syncBastion({
      settings: settings(scene.settings),
      fetch: platform(scene, calls),
      sleep: async () => {},
    });
    const changes = calls.filter((call) => !["GET", "HEAD"].includes(call.method));
    return { result, calls, changes };
  }

  it.each<[string, Scene, ResolvedSettings]>([
    [
      "another ROM build",
      { env: envOf(withRom(OLD_ROM)) },
      withRom(PINNED_ROM),
    ],
    [
      "another image build",
      { env: envOf({ ...withRom(PINNED_ROM), bastionImage: OLD_IMAGE }) },
      withRom(PINNED_ROM),
    ],
    [
      "no record of its settings",
      { env: { BB_BASTION_SANDBOX_ROM: PINNED_ROM } },
      withRom(PINNED_ROM),
    ],
    [
      "old settings and sandboxes that do not run",
      {
        settings: withTtl(ROM),
        sandboxes: [sandbox("standby"), sandbox("stopped")],
      },
      withTtl(PINNED_ROM),
    ],
    [
      "old settings and a template build that runs",
      {
        settings: withTtl(ROM),
        sandboxes: [{ name: "bbx-tpl-717cea0726ab", state: "running" }],
      },
      withTtl(PINNED_ROM),
    ],
    [
      "an old Unikraft Cloud token",
      { settings: { ukcToken: "new-token" } },
      { ...withRom(PINNED_ROM), ukcToken: "new-token" },
    ],
    [
      "old settings when the ROM and the image are not published",
      {
        env: envOf({ ...withRom(OLD_ROM), bastionImage: OLD_IMAGE }),
        settings: { ...withTtl(ROM), bastionImage: IMAGE },
        published: false,
      },
      { ...withTtl(OLD_ROM), bastionImage: OLD_IMAGE },
    ],
    [
      "another ROM than the one from another registry",
      { settings: withRom("ghcr.io/acme/rom:1") },
      withRom("ghcr.io/acme/rom:1"),
    ],
  ])("restarts in place a bastion that has %s", async (_name, scene, wanted) => {
    const { result, changes } = await sync(scene);
    const { image, env, roms } = buildCreateRequest(wanted);
    const target = { uuid: "instance-uuid" };
    expect(result).toBe("restarted");
    expect(changes.map(({ method, url, body }) => [method, url, body])).toEqual([
      [
        "PATCH",
        "https://api.fra.unikraft.cloud/v1/instances",
        [
          { ...target, prop: "image", op: "set", value: image },
          { ...target, prop: "env", op: "add", value: env },
          { ...target, prop: "roms", op: "set", value: roms },
        ],
      ],
      ["PUT", "https://api.fra.unikraft.cloud/v1/instances/stop", [target]],
      ["PUT", "https://api.fra.unikraft.cloud/v1/instances/start", [target]],
      ["POST", "https://bb-bastion-abc.fra0.unikraft.app/v1/template/warm", {}],
    ]);
  });

  it.each<[string, SyncResult, Scene]>([
    ["it has the settings and the published build", "current", {}],
    [
      "it has the build that the setting names by digest",
      "current",
      { settings: withRom(`${ROM}@${DIGEST}`) },
    ],
    [
      "a sandbox runs",
      "waiting",
      { settings: withTtl(ROM), sandboxes: [sandbox("standby"), sandbox("running")] },
    ],
    [
      "a sandbox starts",
      "waiting",
      { settings: withTtl(ROM), sandboxes: [sandbox("creating")] },
    ],
    [
      "only the ROM changed and it is not published",
      "current",
      { env: envOf(withRom(OLD_ROM)), published: false },
    ],
    ["nobody started it", "current", { instances: [] }],
    [
      "the user stopped it",
      "current",
      { instances: [{ ...INSTANCE, state: "stopped" }] },
    ],
    [
      "it has the ROM from another registry",
      "current",
      {
        env: envOf(withRom("ghcr.io/acme/rom:1")),
        settings: withRom("ghcr.io/acme/rom:1"),
      },
    ],
    [
      "the user runs it",
      "current",
      { settings: { mode: "external", bastionUrl: "https://bastion.example" } },
    ],
  ])("leaves the bastion alone when %s", async (_name, expected, scene) => {
    const { result, calls, changes } = await sync(scene);
    expect(result).toBe(expected);
    expect(changes).toEqual([]);
    expect(calls.filter((call) => call.url.includes("ghcr.io"))).toEqual([]);
  });
});

describe("stopBastion", () => {
  it("deletes only the bastion instance", async () => {
    const calls: Call[] = [];
    const fetchImpl = router((call) => {
      if (call.url.includes("/v1/instances?details")) {
        return json({ status: "success", op_time_us: 1, data: { instances: [INSTANCE] } });
      }
      if (call.method === "DELETE") {
        return json({ status: "success", op_time_us: 1, data: { instances: [] } });
      }
      return undefined;
    }, calls);
    expect(await stopBastion({ settings: settings(), fetch: fetchImpl })).toEqual({
      deleted: true,
    });
    const remove = calls.find((call) => call.method === "DELETE");
    expect(remove?.url).toBe("https://api.fra.unikraft.cloud/v1/instances");
    expect(remove?.body).toEqual([{ uuid: "instance-uuid" }]);
  });

  it("reports nothing to delete when the instance is gone", async () => {
    const fetchImpl = router(() =>
      json({ status: "success", op_time_us: 1, data: { instances: [] } }),
    );
    expect(await stopBastion({ settings: settings(), fetch: fetchImpl })).toEqual({
      deleted: false,
    });
  });

  it("deletes nothing in external mode", async () => {
    const calls: Call[] = [];
    const fetchImpl = router(() => undefined, calls);
    expect(
      await stopBastion({
        settings: settings({ mode: "external", bastionUrl: "https://bastion.example" }),
        fetch: fetchImpl,
      }),
    ).toEqual({ deleted: false });
    expect(calls).toHaveLength(0);
  });
});

describe("consoleInstanceUrl", () => {
  it("addresses one instance in the console", () => {
    expect(consoleInstanceUrl("acme", "fra", "bbx-thr-1")).toBe(
      "https://console.unikraft.cloud/org/acme/instances/fra/bbx-thr-1",
    );
  });
});

describe("ukcOrgFromToken", () => {
  it.each([
    ["robot$acme.users.kraftcloud:secret", "acme"],
    ["robot$acme_labs.users.kraftcloud:secret", "acme_labs"],
    ["acme:secret", "acme"],
  ])("reads the organization out of %s", (token, org) => {
    expect(ukcOrgFromToken(Buffer.from(token).toString("base64"))).toBe(org);
  });

  it("gives up on a token it cannot read", () => {
    expect(ukcOrgFromToken("")).toBe("");
    expect(ukcOrgFromToken("not a token")).toBe("");
  });
});
