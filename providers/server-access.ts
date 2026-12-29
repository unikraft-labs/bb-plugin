import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SANDBOX_LISTEN_PORT } from "../bastion/lifecycle";
import { MACHINE_PROVIDER_ID } from "./environment";
import { toAvailability, type ProviderStatus } from "./status";

export const SERVER_ACCESS_PROVIDER_ID = "unikraft-cloud";

export interface ServerAccessDeps {
  status(): ProviderStatus;
}

const SERVER_URL = `http://127.0.0.1:${SANDBOX_LISTEN_PORT}`;

export function registerServerAccess(
  bb: BbPluginApi,
  deps: ServerAccessDeps,
): void {
  bb.experimental_serverAccess.register({
    id: SERVER_ACCESS_PROVIDER_ID,
    displayName: "Unikraft Cloud",
    description:
      "Reach this bb server from a Unikraft Cloud sandbox over the plugin's tunnel.",
    // With the `serverRoutes` experiment on, bb ranks "relay" above "custom".
    // This address answers only inside a sandbox.
    routeKind: "custom",
    // bb shows "Machines cannot reach this bb yet" and blocks a new thread if the
    // only address here is a loopback one, so this route reports no address.
    availability: () => toAvailability(deps.status()),
    async acquire(context) {
      const host = await bb.sdk.hosts.get({ hostId: context.hostId });
      if (host.machineProviderId !== MACHINE_PROVIDER_ID) {
        return {
          status: "failed",
          message:
            "The Unikraft Cloud route works only for Unikraft Cloud sandboxes. Set up another route in Settings → Machines.",
        };
      }
      const status = deps.status();
      if (status.kind !== "ready") {
        return { status: "failed", message: status.message };
      }
      return { id: context.hostId, serverUrl: SERVER_URL };
    },
    async release() {},
  });
}
