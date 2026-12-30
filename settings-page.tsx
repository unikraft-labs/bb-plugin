import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  experimental_useThread as useThread,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { Textarea } from "@/components/ui/textarea";
import { formatEnv, parseEnv } from "@/lib/env-lines";
import { errorMessage } from "@/lib/error-message";
import { SANDBOX_POLL_MS } from "@/lib/sandbox-poll";
import { sameSize, sizeLabel } from "@/lib/sizes";
import { cn } from "@/lib/utils";
import { DEFAULT_IMAGE_REPOSITORY } from "./configuration";
import type {
  BastionStatus,
  rpcContract,
  SandboxView,
  SettingsView,
} from "./server";
import {
  DEFAULT_IMAGE_CONTENTS,
  imageCommands,
  STARTER_DOCKERFILE,
  UNIKRAFT_CLI_URL,
} from "./image-guide";
import type { SettingsPatch } from "./settings-store";

const CONSOLE_URL = "https://console.unikraft.cloud";

type Save = (patch: SettingsPatch) => Promise<void>;

export function SettingsPage() {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<BastionStatus | null>(null);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [sandboxes, setSandboxes] = useState<SandboxView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await rpc.call("bastion.status");
      setStatus(next);
      setError(null);
      const phase = phaseOf(next);
      if (phase === "starting") return;
      if (phase !== "ready") return setSandboxes(null);
      setSandboxes((await rpc.call("sandboxes.list")).sandboxes);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [rpc]);

  const readSettings = useCallback(() => {
    rpc.call("settings.read").then(setSettings, (cause) => {
      setError(errorMessage(cause));
    });
  }, [rpc]);

  useEffect(() => {
    void refresh();
    readSettings();
    const timer = setInterval(() => void refresh(), SANDBOX_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, readSettings]);

  useRealtime("bastion-changed", () => {
    void refresh();
    readSettings();
  });

  const save: Save = async (patch) => {
    setSettings(await rpc.call("settings.update", patch));
  };

  if (status === null || settings === null) {
    return (
      <SettingsList>
        <SettingsListMessage tone={error === null ? "muted" : "error"}>
          {error ?? "Loading…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }

  const managed = settings.mode === "managed";
  return (
    <div className="space-y-6">
      {status.configured ? (
        <StatusCard status={status} sandboxes={sandboxes} refresh={refresh} />
      ) : (
        <SetupCard missing={status.missing} />
      )}
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
      {status.configured ? (
        <>
          <SizesCard settings={settings} save={save} />
          {managed ? (
            <ImagesCard settings={settings} org={status.org} save={save} />
          ) : null}
          {sandboxes === null ? null : (
            <SandboxesCard settings={settings} sandboxes={sandboxes} />
          )}
        </>
      ) : null}
      <Advanced settings={settings} status={status} save={save} />
    </div>
  );
}

function SetupCard({ missing }: { missing: string[] }) {
  const hasToken = !missing.includes("ukcToken");
  return (
    <SettingsSection>
      <ol className="space-y-4">
        <SetupStep
          number={1}
          done={hasToken}
          title="Make a token"
          action={
            <Button variant="outline" size="sm" asChild>
              <a href={CONSOLE_URL} target="_blank" rel="noreferrer">
                Open the console
                <Icon name="ArrowUpRight" />
              </a>
            </Button>
          }
        >
          Open the console and select your organization. Go to Settings, then
          API keys, and make a token.
        </SetupStep>
        <SetupStep
          number={2}
          done={false}
          title={
            hasToken
              ? "Select a metro above"
              : "Paste the token above and select a metro"
          }
        >
          The metro is the place where your sandboxes run. Select the one
          nearest to you.
        </SetupStep>
        <SetupStep number={3} done={false} title="Wait for the bastion">
          The plugin starts the bastion, a small server in your account that
          wakes your sandboxes. Then you can start a thread.
        </SetupStep>
      </ol>
    </SettingsSection>
  );
}

function SetupStep({
  number,
  done,
  title,
  action,
  children,
}: {
  number: number;
  done: boolean;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground">
        {done ? (
          <Icon name="Check" className="size-3" aria-label="Done" />
        ) : (
          number
        )}
      </span>
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs leading-snug text-muted-foreground">{children}</p>
        {action === undefined ? null : <div className="pt-1">{action}</div>}
      </div>
    </li>
  );
}

type Phase = "starting" | "ready" | "stopped" | "failed";

const PHASE_TITLE: Record<Phase, string> = {
  starting: "The bastion starts",
  ready: "Ready",
  stopped: "The bastion is stopped",
  failed: "Not ready",
};

function phaseOf(status: BastionStatus): Phase {
  if (status.starting) return "starting";
  if (status.message === null) return "ready";
  if (status.bastionUrl === "" && status.error === null) return "stopped";
  return "failed";
}

function countText(sandboxes: SandboxView[]): string {
  const running = sandboxes.filter(({ state }) => state === "running").length;
  const sleeping = sandboxes.filter(({ state }) => state === "standby").length;
  if (sandboxes.length === 0) return "no sandboxes";
  return `${running} running, ${sleeping} sleeping`;
}

type Confirmation = "stop" | "delete";

const CONFIRMATIONS = {
  stop: {
    title: "Stop the bastion?",
    description:
      "This deletes the bastion instance. Sandboxes keep their files, but threads cannot use them until you start the bastion again.",
    label: "Stop bastion",
  },
  delete: {
    title: "Delete all sandboxes?",
    description:
      "This deletes each sandbox and its files. The threads that run on them lose their machine. You cannot undo this.",
    label: "Delete all",
  },
} satisfies Record<Confirmation, Record<string, string>>;

function StatusCard({
  status,
  sandboxes,
  refresh,
}: {
  status: BastionStatus;
  sandboxes: SandboxView[] | null;
  refresh: () => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
    await refresh();
  };
  const start = () => run(() => rpc.call("bastion.start"));

  const phase = phaseOf(status);
  const facts = [
    status.org,
    status.metro,
    sandboxes === null ? null : countText(sandboxes),
  ].filter((fact) => fact !== null);
  const problem =
    error ??
    status.error ??
    (phase === "failed" ? status.message : null);

  return (
    <SettingsList>
      <SettingsListItem
        title={PHASE_TITLE[phase]}
        meta={phase === "ready" ? facts : []}
        leading={
          phase === "starting" ? (
            <Icon name="Spinner" className="size-3.5 animate-spin" />
          ) : (
            <Dot
              tone={
                phase === "stopped"
                  ? "bg-muted-foreground"
                  : phase === "failed" || problem !== null
                    ? "bg-warning"
                    : "bg-success"
              }
            />
          )
        }
        description={
          phase === "starting"
            ? "This can take up to a minute. You can leave this page."
            : phase === "stopped"
              ? "Threads cannot use Unikraft Cloud until you start it."
              : (status.pendingUpdate ?? undefined)
        }
        error={problem ?? undefined}
        control={
          <>
            {phase === "stopped" || phase === "failed" ? (
              <Button size="sm" disabled={busy} onClick={() => void start()}>
                {phase === "stopped" ? "Start bastion" : "Try again"}
              </Button>
            ) : null}
            {status.consoleUrl === null ? null : (
              <Button variant="outline" size="sm" asChild>
                <a href={status.consoleUrl} target="_blank" rel="noreferrer">
                  Console
                  <Icon name="ArrowUpRight" />
                </a>
              </Button>
            )}
            <MoreMenu label="Bastion actions" disabled={busy}>
              <DropdownMenuItem
                disabled={!status.ready}
                onSelect={() =>
                  void run(() => rpc.call("template.warm", { force: true }))
                }
              >
                Build the template again
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={phase === "stopped" || status.mode !== "managed"}
                onSelect={() => setConfirmation("stop")}
              >
                Stop bastion
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!status.ready}
                className="text-destructive-text"
                onSelect={() => setConfirmation("delete")}
              >
                Delete all sandboxes
              </DropdownMenuItem>
            </MoreMenu>
          </>
        }
      />
      <ConfirmDialog
        confirmation={confirmation}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          setConfirmation(null);
          void run(() =>
            confirmation === "stop"
              ? rpc.call("bastion.stop")
              : rpc.call("sandboxes.deleteAll"),
          );
        }}
      />
    </SettingsList>
  );
}

function Dot({ tone }: { tone: string }) {
  return <span className={cn("size-2 rounded-full", tone)} aria-hidden />;
}

function MoreMenu({
  label,
  disabled = false,
  children,
}: {
  label: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={label}
          disabled={disabled}
        >
          <Icon name="MoreHorizontal" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConfirmDialog({
  confirmation,
  onCancel,
  onConfirm,
}: {
  confirmation: Confirmation | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const text = confirmation === null ? null : CONFIRMATIONS[confirmation];
  return (
    <Dialog open={text !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{text?.title}</DialogTitle>
          <DialogDescription>{text?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm}>
            {text?.label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface Named {
  name: string;
}

interface EditorProps<Entry> {
  entry: Entry | null;
  onSave: (entry: Entry) => Promise<void>;
  onCancel: () => void;
}

function ChoiceCard<Entry extends Named>({
  title,
  description,
  addLabel,
  builtIn,
  builtInNote,
  entries,
  selected,
  detail,
  Editor,
  save,
  children,
}: {
  title: string;
  description: string;
  addLabel: string;
  builtIn?: Entry;
  builtInNote?: string;
  entries: Entry[];
  selected: string;
  detail: (entry: Entry) => string;
  Editor: ComponentType<EditorProps<Entry>>;
  save: (entries: Entry[], selected: string) => Promise<void>;
  children?: ReactNode;
}) {
  const group = useId();
  const [editing, setEditing] = useState<Entry | "new" | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: Entry[], nextSelected: string) => {
    setPending(nextSelected);
    setError(null);
    try {
      await save(next, nextSelected);
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setPending(null);
  };
  const close = () => setEditing(null);

  return (
    <SettingsSection
      title={title}
      description={description}
      actionPlacement="inline"
      action={
        <Button
          variant="outline"
          size="sm"
          disabled={editing !== null}
          onClick={() => setEditing("new")}
        >
          <Icon name="Plus" />
          {addLabel}
        </Button>
      }
    >
      <div role="radiogroup" aria-label={title} className="divide-y divide-border">
        {[...(builtIn === undefined ? [] : [builtIn]), ...entries].map((entry) =>
          entry === editing ? (
            <Editor
              key={entry.name}
              entry={entry}
              onCancel={close}
              onSave={async (next) => {
                await save(
                  entries.map((other) => (other === entry ? next : other)),
                  selected === entry.name ? next.name : selected,
                );
                close();
              }}
            />
          ) : (
            <div
              key={entry.name}
              className="flex min-h-10 items-center gap-3 py-1 text-sm first:pt-0 last:pb-0"
            >
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input
                  type="radio"
                  name={group}
                  checked={entry.name === (pending ?? selected)}
                  onChange={() => void change(entries, entry.name)}
                  className="size-4 shrink-0 accent-foreground"
                />
                <span className="min-w-0 break-words">
                  <span className="font-medium text-foreground">
                    {entry.name}
                  </span>{" "}
                  <span className="text-xs text-muted-foreground">
                    {detail(entry)}
                  </span>
                  {entry === builtIn && builtInNote !== undefined ? (
                    <span className="block text-xs text-muted-foreground">
                      {builtInNote}
                    </span>
                  ) : null}
                </span>
              </label>
              {entry === builtIn ? null : (
                <MoreMenu
                  label={`Actions for ${entry.name}`}
                  disabled={editing !== null}
                >
                  <DropdownMenuItem onSelect={() => setEditing(entry)}>
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={entry.name === selected}
                    onSelect={() =>
                      void change(
                        entries.filter((other) => other !== entry),
                        selected,
                      )
                    }
                  >
                    {entry.name === selected
                      ? "Remove (select another default first)"
                      : "Remove"}
                  </DropdownMenuItem>
                </MoreMenu>
              )}
            </div>
          ),
        )}
        {editing === "new" ? (
          <Editor
            entry={null}
            onCancel={close}
            onSave={async (next) => {
              await save([...entries, next], selected);
              close();
            }}
          />
        ) : null}
      </div>
      {error === null ? null : (
        <p role="alert" className="mt-2 text-xs text-destructive-text">
          {error}
        </p>
      )}
      {children}
    </SettingsSection>
  );
}

function EditorForm({
  children,
  onSave,
  onCancel,
}: {
  children: ReactNode;
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2 py-3 first:pt-0 last:pb-0"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        onSave().catch((cause) => {
          setError(errorMessage(cause));
          setBusy(false);
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        {children}
        <Button type="submit" size="sm" disabled={busy}>
          Save
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
    </form>
  );
}

function EditorField({
  label,
  className,
  onChange,
  ...input
}: {
  label: string;
  className: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  type?: string;
  step?: string;
}) {
  return (
    <label className={cn("space-y-1 text-xs text-muted-foreground", className)}>
      {label}
      <Input
        className="h-8"
        onChange={(event) => onChange(event.target.value)}
        {...input}
      />
    </label>
  );
}

type SizeEntry = SettingsView["sizes"][number];
type ImageEntry = SettingsView["images"][number];

function SizeEditor({ entry, onSave, onCancel }: EditorProps<SizeEntry>) {
  const [name, setName] = useState(entry?.name ?? "");
  const [vcpus, setVcpus] = useState(String(entry?.vcpus ?? 2));
  const [memory, setMemory] = useState(String((entry?.memoryMb ?? 4096) / 1024));
  return (
    <EditorForm
      onCancel={onCancel}
      onSave={() =>
        onSave({
          name,
          vcpus: Number(vcpus),
          memoryMb: Math.round(Number(memory) * 1024),
        })
      }
    >
      <EditorField
        autoFocus
        label="Name"
        className="min-w-36 flex-1"
        value={name}
        onChange={setName}
      />
      <EditorField
        label="vCPUs"
        className="w-20"
        type="number"
        value={vcpus}
        onChange={setVcpus}
      />
      <EditorField
        label="Memory (GiB)"
        className="w-28"
        type="number"
        step="any"
        value={memory}
        onChange={setMemory}
      />
    </EditorForm>
  );
}

function ImageEditor({ entry, onSave, onCancel }: EditorProps<ImageEntry>) {
  const [name, setName] = useState(entry?.name ?? "");
  const [reference, setReference] = useState(entry?.reference ?? "");
  return (
    <EditorForm
      onCancel={onCancel}
      onSave={() => onSave({ name, reference })}
    >
      <EditorField
        autoFocus
        label="Name"
        className="min-w-36 flex-1"
        value={name}
        onChange={setName}
      />
      <EditorField
        label="Image"
        className="min-w-56 flex-[2]"
        placeholder="index.unikraft.io/acme/web:latest"
        value={reference}
        onChange={setReference}
      />
    </EditorForm>
  );
}

function SizesCard({ settings, save }: { settings: SettingsView; save: Save }) {
  return (
    <ChoiceCard
      title="Sizes"
      description="A new thread uses the default size unless you select another."
      addLabel="Add size"
      entries={settings.sizes}
      selected={settings.defaultSize}
      detail={sizeLabel}
      Editor={SizeEditor}
      save={(sizes, defaultSize) => save({ sizes, defaultSize })}
    />
  );
}

function ImagesCard({
  settings,
  org,
  save,
}: {
  settings: SettingsView;
  org: BastionStatus["org"];
  save: Save;
}) {
  return (
    <ChoiceCard
      title="Images"
      description="What a sandbox has on its disk when it starts. The default image starts the fastest."
      addLabel="Add image"
      builtIn={settings.builtInImage}
      builtInNote={`${DEFAULT_IMAGE_CONTENTS} Each sandbox also has Claude Code.`}
      entries={settings.images}
      selected={settings.defaultImage}
      detail={(image) =>
        image === settings.builtInImage
          ? DEFAULT_IMAGE_REPOSITORY
          : image.reference
      }
      Editor={ImageEditor}
      save={(images, defaultImage) => save({ images, defaultImage })}
    >
      <ImageGuide org={org} />
    </ChoiceCard>
  );
}

function ImageGuide({ org }: { org: BastionStatus["org"] }) {
  const { image, build } = imageCommands(org);
  return (
    <details className="group mt-3 border-t border-border pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm text-foreground [&::-webkit-details-marker]:hidden">
        <Icon
          name="ChevronRight"
          className="size-3.5 transition-transform group-open:rotate-90"
        />
        Make your own image
      </summary>
      <ol className="mt-3 space-y-4">
        <SetupStep
          number={1}
          done={false}
          title="Get a Dockerfile to start from"
          action={<CopyButton label="Copy Dockerfile" text={STARTER_DOCKERFILE} />}
        >
          It starts from the default image. Save it as <code>Dockerfile</code>{" "}
          in an empty folder, and add your tools at the end of the file.
        </SetupStep>
        <SetupStep
          number={2}
          done={false}
          title="Build the image and publish it"
          action={<Command text={build} />}
        >
          You need Docker and the{" "}
          <a
            href={UNIKRAFT_CLI_URL}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Unikraft CLI
          </a>
          . Run <code>unikraft login</code> one time. Use a new tag for each
          build, such as v2. With the same tag, a sandbox can still get the old
          image.
        </SetupStep>
        <SetupStep
          number={3}
          done={false}
          title="Add the image to this list"
          action={<Command text={image} />}
        >
          Select Add image, and enter this as the image.
        </SetupStep>
      </ol>
    </details>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 whitespace-pre-wrap py-1 text-xs [overflow-wrap:anywhere]">
        {text}
      </code>
      <CopyButton text={text} />
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("failed");
    }
    setTimeout(() => setResult(null), 2000);
  };
  const said =
    result === null ? label : result === "copied" ? "Copied" : "Could not copy";
  return (
    <Button
      variant={label === undefined ? "ghost" : "outline"}
      size="sm"
      aria-label={said ?? "Copy"}
      onClick={() => void copy()}
    >
      <Icon name={result === "copied" ? "Check" : "Copy"} />
      {said}
    </Button>
  );
}

function SandboxesCard({
  settings,
  sandboxes,
}: {
  settings: SettingsView;
  sandboxes: SandboxView[];
}) {
  return (
    <SettingsSection
      title="Sandboxes"
      description={`A sandbox sleeps ${seconds(settings.cooldownMs)} after a turn and uses no CPU or memory until your next message.`}
    >
      {sandboxes.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No sandboxes. Start a thread on Unikraft Cloud Sandbox to make one.
        </p>
      ) : (
        <div role="list" className="divide-y divide-border">
          {sandboxes.map((sandbox) => (
            <SandboxRow
              key={sandbox.id}
              sandbox={sandbox}
              sizes={settings.sizes}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );
}

function seconds(ms: number): string {
  return ms === 1000 ? "1 second" : `${ms / 1000} seconds`;
}

const STATES: Record<string, { label: string; tone: string }> = {
  running: { label: "Running", tone: "bg-success" },
  standby: { label: "Sleeping", tone: "bg-muted-foreground" },
  stopped: { label: "Stopped", tone: "bg-muted-foreground" },
  creating: { label: "Starting", tone: "bg-warning" },
  deleting: { label: "Deleting", tone: "bg-warning" },
};

function SandboxRow({
  sandbox,
  sizes,
}: {
  sandbox: SandboxView;
  sizes: SizeEntry[];
}) {
  const { thread } = useThread(sandbox.id);
  const navigate = useBbNavigate();
  const state = STATES[sandbox.state] ?? {
    label: sandbox.state,
    tone: "bg-muted-foreground",
  };
  const size = sizes.find((entry) => sameSize(entry, sandbox));
  return (
    <SettingsListItem
      leading={<Dot tone={state.tone} />}
      title={
        thread === null ? (
          sandbox.name
        ) : (
          <button
            type="button"
            className="text-left hover:underline"
            onClick={() => navigate.toThread(thread.id)}
          >
            {thread.title ?? thread.titleFallback ?? sandbox.name}
          </button>
        )
      }
      meta={[
        state.label,
        size?.name ?? sizeLabel(sandbox),
        ...sandbox.services.map(({ port, url }) => (
          <a
            key={port}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Port {port}
          </a>
        )),
      ]}
    />
  );
}

function Advanced({
  settings,
  status,
  save,
}: {
  settings: SettingsView;
  status: BastionStatus;
  save: Save;
}) {
  const managed = settings.mode === "managed";
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-foreground [&::-webkit-details-marker]:hidden">
        <Icon
          name="ChevronRight"
          className="size-3.5 transition-transform group-open:rotate-90"
        />
        Advanced
      </summary>
      <div className="mt-3 space-y-5 rounded-lg border border-border bg-card px-4 py-3.5">
        {managed ? (
          <>
            <TextSetting
              multiline
              label="Environment variables"
              description="Each sandbox gets them. Write one NAME=value on each line."
              value={formatEnv(settings.env)}
              save={async (text) => save({ env: parseEnv(text) })}
            />
            <TextSetting
              multiline
              label="Prepare commands"
              description="Shell commands that run one time in each new sandbox, before the first turn. Write one on each line."
              value={settings.prepare}
              save={(prepare) => save({ prepare })}
            />
            <TextSetting
              label="Sleep after (seconds)"
              description="How long a sandbox waits after the last activity."
              value={String(settings.cooldownMs / 1000)}
              save={(text) =>
                save({ cooldownMs: Math.round(Number(text) * 1000) || 0 })
              }
            />
            <TextSetting
              label="Delete a stopped sandbox after"
              description="A duration in hours or minutes, such as 168h or 90m."
              value={settings.ttl}
              save={(ttl) => save({ ttl })}
            />
          </>
        ) : null}
        <TextSetting
          label="Organization"
          description="The links to the console use it."
          placeholder={status.org ?? ""}
          value={settings.ukcOrg}
          save={(ukcOrg) => save({ ukcOrg })}
        />
        {managed ? (
          <>
            <TextSetting
              label="Another metro"
              description="For a metro that is not in the list above. It replaces the one that you selected."
              value={settings.otherMetro}
              save={(otherMetro) => save({ otherMetro })}
            />
            <TextSetting
              label="Sandbox ROM"
              description="It holds bb and the agent tools. Leave it empty to use the one for this bb version."
              value={settings.sandboxRom}
              save={(sandboxRom) => save({ sandboxRom })}
            />
            <TextSetting
              label="Bastion image"
              description="A new image applies after you stop the bastion and start it again."
              value={settings.bastionImage}
              save={(bastionImage) => save({ bastionImage })}
            />
          </>
        ) : null}
        <OwnBastion settings={settings} save={save} />
      </div>
    </details>
  );
}

function TextSetting({
  label,
  description,
  value,
  placeholder,
  multiline = false,
  save,
}: {
  label: string;
  description: string;
  value: string;
  placeholder?: string;
  multiline?: boolean;
  save: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const commit = async () => {
    if (draft === null) return;
    try {
      if (draft !== value) await save(draft);
      setDraft(null);
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const field = {
    "aria-label": label,
    "aria-invalid": error !== null,
    placeholder,
    value: draft ?? value,
    onBlur: () => void commit(),
  };
  return (
    <SettingsWithControl
      label={label}
      description={description}
      controlPlacement={multiline ? "below" : "inline"}
    >
      <div
        className={cn("space-y-1", !multiline && "@min-[36rem]/settings:w-64")}
      >
        {multiline ? (
          <Textarea
            {...field}
            rows={3}
            spellCheck={false}
            className="font-mono text-xs"
            onChange={(event) => setDraft(event.target.value)}
          />
        ) : (
          <Input
            {...field}
            className="h-8"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void commit()}
          />
        )}
        {error === null ? null : (
          <p role="alert" className="text-xs text-destructive-text">
            {error}
          </p>
        )}
      </div>
    </SettingsWithControl>
  );
}

function OwnBastion({ settings, save }: { settings: SettingsView; save: Save }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const external = settings.mode === "external";
  return (
    <SettingsWithControl
      label="Your own bastion"
      description={
        external
          ? `This bb uses ${settings.bastionUrl}. That bastion sets the image, the environment variables and the prepare commands.`
          : "Use a bastion that you deployed. The plugin then needs no Unikraft Cloud token."
      }
      controlPlacement={open ? "below" : "inline"}
    >
      {open ? (
        <EditorForm
          onCancel={() => setOpen(false)}
          onSave={async () => {
            if (url.trim() === "" || token.trim() === "") {
              throw new Error("Enter the URL and the token of your bastion.");
            }
            await save({
              mode: "external",
              bastionUrl: url,
              bastionToken: token,
            });
            setOpen(false);
            setToken("");
          }}
        >
          <EditorField
            autoFocus
            label="URL"
            className="min-w-56 flex-[2]"
            placeholder="https://bastion.example.com"
            value={url}
            onChange={setUrl}
          />
          <EditorField
            label="Token"
            className="min-w-36 flex-1"
            type="password"
            value={token}
            onChange={setToken}
          />
        </EditorForm>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setUrl(external ? settings.bastionUrl : "");
              setOpen(true);
            }}
          >
            {external ? "Change" : "Use your own"}
          </Button>
          {external ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void save({ mode: "managed" })}
            >
              Let the plugin make one
            </Button>
          ) : null}
        </div>
      )}
    </SettingsWithControl>
  );
}
