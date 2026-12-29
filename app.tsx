import { useEffect, useState } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalThreadContextSegmentInput,
  ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk";
import { SandboxMenu } from "./sandbox-menu";
import type { rpcContract, SandboxView } from "./server";
import { SettingsPage } from "./settings-page";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { decorateTree, shortInstanceName } from "@/lib/machine-line";
import {
  serviceLinks,
  type SandboxServiceLink,
} from "@/lib/sandbox-services";
import {
  nextInterval,
  SANDBOX_POLL_MS,
  type PollOutcome,
} from "@/lib/sandbox-poll";
import {
  consoleUrlFor,
  rememberSandbox,
  subscribeSandboxes,
} from "@/lib/sandbox-store";
import { cn } from "@/lib/utils";

const MACHINE_PROVIDER_ID = "unikraft-cloud-sandbox";

const SANDBOX_STATE_DOT: Record<string, string> = {
  running: "bg-emerald-500",
  standby: "bg-indigo-500",
  stopped: "bg-muted-foreground",
  creating: "bg-amber-500",
  deleting: "bg-amber-500",
};

function useSandbox(threadId: string | null): {
  sandbox: SandboxView | null;
  consoleUrl: string | null;
} {
  const rpc = useRpc<typeof rpcContract>();
  const [sandbox, setSandbox] = useState<SandboxView | null>(null);
  const [consoleUrl, setConsoleUrl] = useState<string | null>(null);
  const [pulse, setPulse] = useState(0);

  useRealtime("bastion-changed", () => setPulse((count) => count + 1));

  useEffect(() => {
    if (threadId === null) {
      setSandbox(null);
      setConsoleUrl(null);
      return;
    }
    let live = true;
    let interval = SANDBOX_POLL_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (outcome: PollOutcome) => {
      if (!live) return;
      interval = nextInterval(interval, outcome);
      timer = setTimeout(poll, interval);
    };
    const poll = () => {
      rpc.call("sandboxes.get", { threadId }).then(
        (result) => {
          if (!live) return;
          setSandbox(result.sandbox);
          setConsoleUrl(result.consoleUrl);
          if (result.sandbox !== null) {
            rememberSandbox(
              shortInstanceName(result.sandbox.name),
              result.consoleUrl,
            );
          }
          schedule(result.sandbox === null ? "missing" : "found");
        },
        () => {
          if (!live) return;
          setSandbox(null);
          setConsoleUrl(null);
          schedule("failed");
        },
      );
    };
    poll();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [rpc, threadId, pulse]);

  return { sandbox, consoleUrl };
}

function SandboxServiceMenu({ links }: { links: SandboxServiceLink[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${links.length} exposed ${links.length === 1 ? "service" : "services"}`}
          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="Plug02" className="size-3" />
          {links.length}
          <Icon name="ChevronDown" className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-0">
        {links.map((link) => (
          <DropdownMenuItem key={link.port} asChild>
            <a
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-xs"
            >
              {link.label}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useSandboxVisible({
  threadId,
}: ExperimentalThreadContextSegmentInput): boolean {
  return useSandbox(threadId).sandbox !== null;
}

function SandboxStatePill({ threadId }: ExperimentalThreadContextSegmentProps) {
  const { sandbox } = useSandbox(threadId);

  if (sandbox === null) return null;
  const links = serviceLinks(sandbox.fqdn, sandbox.services);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        role="status"
        aria-label={`Unikraft Cloud sandbox ${sandbox.state}`}
        title={`${sandbox.name} · ${sandbox.state}`}
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
      >
        <span
          className={cn(
            "size-1.5 rounded-full",
            SANDBOX_STATE_DOT[sandbox.state] ?? "bg-muted-foreground",
          )}
          aria-hidden
        />
        {sandbox.state}
      </span>
      {links.length === 0 ? null : <SandboxServiceMenu links={links} />}
    </span>
  );
}

function decorateMachineLines(root: Node): void {
  try {
    decorateTree(root, consoleUrlFor);
  } catch {
    return;
  }
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "unikraft-cloud",
    title: "Unikraft Cloud",
    component: SettingsPage,
  });
  app.contentScripts.register({
    id: "sandbox-console-link",
    mount(context) {
      decorateMachineLines(document.body);
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "characterData") {
            decorateMachineLines(record.target);
            continue;
          }
          for (const node of Array.from(record.addedNodes)) {
            decorateMachineLines(node);
          }
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      const unsubscribe = subscribeSandboxes(() => {
        decorateMachineLines(document.body);
      });
      const stop = () => {
        observer.disconnect();
        unsubscribe();
      };
      context.signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
  });
  app.slots.experimental_machineProviderInputs({
    machineProviderId: MACHINE_PROVIDER_ID,
    component: SandboxMenu,
  });
  app.slots.experimental_threadContextSegment({
    id: "sandbox-state",
    title: "Unikraft Cloud sandbox",
    group: "2_sandbox",
    useVisible: useSandboxVisible,
    summary: SandboxStatePill,
  });
});
