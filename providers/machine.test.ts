import { describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BbBastionPluginApi } from "../bastion/api/index";
import { BastionError } from "../bastion/client";
import { BastionRequestError } from "../bastion/transport";
import {
  isNotFound,
  MACHINE_INPUTS_SCHEMA,
  registerMachine,
  sandboxExecutor,
  toBootstrapRequest,
} from "./machine";

describe("toBootstrapRequest", () => {
  it("maps the enrollment payload to the contract's field names", () => {
    expect(
      toBootstrapRequest(
        JSON.stringify({
          hostId: "host-1",
          serverUrl: "http://127.0.0.1:7443",
          headers: { "x-bb-enrollment": "1" },
          credential: "secret",
          expiresAt: "2026-01-01T00:00:00Z",
        }),
      ),
    ).toEqual({
      host_id: "host-1",
      server_url: "http://127.0.0.1:7443",
      headers: { "x-bb-enrollment": "1" },
      credential: "secret",
      expires_at: "2026-01-01T00:00:00Z",
    });
  });

  it("omits absent headers", () => {
    const request = toBootstrapRequest(
      JSON.stringify({
        hostId: "host-1",
        serverUrl: "http://127.0.0.1:7443",
        credential: "secret",
        expiresAt: "2026-01-01T00:00:00Z",
      }),
    );
    expect("headers" in request).toBe(false);
  });

  it("rejects a payload that is not an enrollment", () => {
    expect(() => toBootstrapRequest("{}")).toThrow();
  });
});

describe("isNotFound", () => {
  it("recognises a missing sandbox", () => {
    expect(isNotFound(new BastionError("gone", 404))).toBe(true);
    expect(isNotFound(new BastionError("boom", 500))).toBe(false);
    expect(isNotFound(new Error("boom"))).toBe(false);
  });
});

function fakeClient(
  bootstrap: (id: string, body: unknown) => unknown,
): BbBastionPluginApi {
  return {
    sandboxes: {
      bootstrapSandbox: async (id: string, params: { body: unknown }) =>
        bootstrap(id, params.body),
    },
  } as unknown as BbBastionPluginApi;
}

function execRequest(stdin: string, output: string[]) {
  return {
    command: ["bb", "machine", "enroll"],
    timeoutMs: 1000,
    signal: new AbortController().signal,
    stdin,
    onOutput: (chunk: string) => output.push(chunk),
  };
}

const ENROLLMENT = JSON.stringify({
  hostId: "host-1",
  serverUrl: "http://127.0.0.1:7443",
  credential: "secret",
  expiresAt: "2026-01-01T00:00:00Z",
});

describe("sandboxExecutor", () => {
  it("forwards the payload to the sandbox and succeeds", async () => {
    const seen: { id: string; body: unknown }[] = [];
    const executor = sandboxExecutor(
      fakeClient((id, body) => {
        seen.push({ id, body });
        return {
          status: "success",
          op_time_us: 1,
          data: { host_id: "host-1", daemon_pid: 42 },
        };
      }),
      "thread-1",
    );
    const output: string[] = [];
    expect(await executor.exec(execRequest(ENROLLMENT, output))).toEqual({
      exitCode: 0,
    });
    expect(seen[0]?.id).toBe("thread-1");
    expect(seen[0]?.body).toMatchObject({ host_id: "host-1" });
    expect(output.join("")).toContain("daemon pid 42");
  });

  it("reports a rejected payload without throwing", async () => {
    const executor = sandboxExecutor(
      fakeClient(() => {
        throw new Error("never reached");
      }),
      "thread-1",
    );
    const output: string[] = [];
    expect(await executor.exec(execRequest("not json", output))).toEqual({
      exitCode: 1,
    });
    expect(output.join("")).toContain("bootstrap payload rejected");
  });

  it("reports a bastion failure without throwing", async () => {
    const executor = sandboxExecutor(
      fakeClient(() => ({
        status: "error",
        message: "the sandbox is gone",
        op_time_us: 1,
      })),
      "thread-1",
    );
    const output: string[] = [];
    expect(await executor.exec(execRequest(ENROLLMENT, output))).toEqual({
      exitCode: 1,
    });
    expect(output.join("")).toContain("the sandbox is gone");
  });
});

type MachineProvider = Parameters<
  BbPluginApi["experimental_machines"]["register"]
>[0];

async function createMachine(answers: (number | "created")[]) {
  const calls: string[] = [];
  const client = {
    sandboxes: {
      createSandbox: async () => {
        calls.push("create");
        const answer = answers.shift();
        if (answer !== "created") {
          throw new BastionRequestError(answer ?? 500, "", `HTTP ${answer}`);
        }
        return {
          status: "success",
          op_time_us: 1,
          data: { id: "thread-1", instance_uuid: "uuid-1", name: "bb-thread-1" },
        };
      },
      deleteSandbox: async (id: string) => {
        calls.push(`delete ${id}`);
        return { status: "success", op_time_us: 1, data: { id } };
      },
    },
  } as unknown as BbBastionPluginApi;

  let provider: MachineProvider | undefined;
  registerMachine(
    {
      experimental_machines: {
        register: (registered: MachineProvider) => {
          provider = registered;
        },
        bootstrap: async () => ({ hostId: "host-1" }),
      },
    } as unknown as BbPluginApi,
    {
      status: () => ({ kind: "ready" }),
      client: () => client,
      defaults: () => ({ vcpus: 2, memoryMb: 4096 }),
    },
  );

  const result = await provider?.create({
    inputs: null,
    key: "thread-1",
    signal: new AbortController().signal,
    checkpoint: async () => {},
    report: { step: () => {} },
  } as unknown as Parameters<MachineProvider["create"]>[0]);
  return { calls, result };
}

describe("machine create", () => {
  it.each([
    {
      name: "replaces a sandbox that was not ready before the request timed out",
      answers: [504, "created" as const],
      calls: ["create", "delete thread-1", "create"],
      result: { status: "created" },
    },
    {
      name: "stops after three requests that timed out",
      answers: [504, 504, 504, "created" as const],
      calls: [
        "create",
        "delete thread-1",
        "create",
        "delete thread-1",
        "create",
      ],
      result: {
        status: "failed",
        message: expect.stringContaining("not ready after 3 tries"),
      },
    },
    {
      name: "does not repeat a request that the bastion refused",
      answers: [502, "created" as const],
      calls: ["create"],
      result: { status: "failed", message: "HTTP 502" },
    },
  ])("$name", async ({ answers, calls, result }) => {
    const created = await createMachine(answers);
    expect(created.calls).toEqual(calls);
    expect(created.result).toMatchObject(result);
  });
});

it("toBootstrapRequest accepts an epoch-millisecond expiry", () => {
  const request = toBootstrapRequest(
    JSON.stringify({
      hostId: "host_1",
      serverUrl: "https://bb.example",
      credential: "cred",
      expiresAt: 1767225600000,
    }),
  );
  expect(request.expires_at).toBe("2026-01-01T00:00:00.000Z");
});

describe("MACHINE_INPUTS_SCHEMA", () => {
  it("accepts an image and a list of ports", () => {
    const parsed = MACHINE_INPUTS_SCHEMA.parse({
      vcpus: 2,
      image: "ubuntu:24.04",
      ports: [8080, 3000],
    });
    expect(parsed).toEqual({
      vcpus: 2,
      image: "ubuntu:24.04",
      ports: [8080, 3000],
    });
  });

  it("rejects a port outside the range", () => {
    expect(() => MACHINE_INPUTS_SCHEMA.parse({ ports: [0] })).toThrow();
    expect(() => MACHINE_INPUTS_SCHEMA.parse({ ports: [70000] })).toThrow();
  });

  it("rejects an empty image", () => {
    expect(() => MACHINE_INPUTS_SCHEMA.parse({ image: "" })).toThrow();
  });
});
