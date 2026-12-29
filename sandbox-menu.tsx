import { useEffect, useRef, useState, type RefObject } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { PluginMachineProviderInputsProps } from "@get-bb/plugin-sdk";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errorMessage } from "@/lib/error-message";
import {
  addPort,
  parseSandboxOptions,
  sizeOf,
  submissionFor,
  type SandboxOptions,
} from "@/lib/sandbox-options";
import { sameSize, sizeLabel, type Size } from "@/lib/sizes";
import type { rpcContract, SettingsView } from "./server";

export function SandboxMenu({
  value,
  onChange,
}: PluginMachineProviderInputsProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [options, setOptions] = useState(() => parseSandboxOptions(value));
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [pulse, setPulse] = useState(0);
  const selectedSize = useRef<HTMLButtonElement>(null);

  useRealtime("bastion-changed", () => setPulse((count) => count + 1));

  useEffect(() => {
    let live = true;
    rpc.call("settings.read").then(
      (view) => {
        if (live) setSettings(view);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [rpc, pulse]);

  const edit = (next: SandboxOptions) => {
    setOptions(next);
    onChange({ status: "ready", value: submissionFor(next) });
  };

  const choices = settings === null ? null : choicesFrom(settings, options);
  const ports = options.ports.length;
  const summary =
    choices === null
      ? "Sandbox options"
      : [
          choices.sizeName,
          choices.imageName,
          ...(ports === 0 ? [] : [ports === 1 ? "1 port" : `${ports} ports`]),
        ].join(" · ");

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 shrink gap-1.5 px-2"
          aria-label="Sandbox options"
        >
          <span className="max-w-56 truncate">{summary}</span>
          <Icon name="ChevronDown" className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 space-y-4"
        mobileTitle="Sandbox options"
        autoFocusRef={selectedSize}
      >
        {settings === null || choices === null ? null : (
          <>
            <SizeChoice
              settings={settings}
              choices={choices}
              selectedRef={selectedSize}
              onSelect={(size) => {
                const { vcpus: _vcpus, memoryMb: _memoryMb, ...rest } = options;
                edit(
                  sameSize(size, choices.defaultSize)
                    ? rest
                    : { ...rest, vcpus: size.vcpus, memoryMb: size.memoryMb },
                );
              }}
            />
            <ImageChoice
              choices={choices}
              onSelect={(reference) => {
                const { image: _image, ...rest } = options;
                edit(
                  reference === choices.defaultImage
                    ? rest
                    : { ...rest, image: reference },
                );
              }}
            />
          </>
        )}
        <PublicPorts
          ports={options.ports}
          onChange={(next) => edit({ ...options, ports: next })}
        />
      </PopoverContent>
    </Popover>
  );
}

interface Choices {
  size: Size;
  sizeName: string;
  defaultSize: Size;
  images: { name: string; reference: string }[];
  image: string;
  imageName: string;
  defaultImage: string;
}

function choicesFrom(
  settings: SettingsView,
  options: SandboxOptions,
): Choices | null {
  const { sizes, builtInImage } = settings;
  const images = [builtInImage, ...settings.images];
  const defaultSize = sizes.find(({ name }) => name === settings.defaultSize);
  const defaultImage = images.find(({ name }) => name === settings.defaultImage);
  if (defaultSize === undefined || defaultImage === undefined) return null;
  const size = sizeOf(options, defaultSize);
  const reference = options.image ?? defaultImage.reference;
  if (!images.some((image) => image.reference === reference)) {
    images.push({ name: reference, reference });
  }
  const named = [defaultSize, ...sizes].find((entry) => sameSize(entry, size));
  return {
    size,
    sizeName: named?.name ?? sizeLabel(size),
    defaultSize,
    images,
    image: reference,
    imageName:
      [defaultImage, ...images].find((image) => image.reference === reference)
        ?.name ?? reference,
    defaultImage: defaultImage.reference,
  };
}

function SizeChoice({
  settings,
  choices,
  selectedRef,
  onSelect,
}: {
  settings: SettingsView;
  choices: Choices;
  selectedRef: RefObject<HTMLButtonElement | null>;
  onSelect: (size: Size) => void;
}) {
  return (
    <div role="group" aria-label="Size" className="space-y-1.5">
      <p className="text-xs font-medium text-foreground">Size</p>
      <div className="grid grid-cols-3 gap-1.5">
        {settings.sizes.map((size) => (
          <button
            key={size.name}
            ref={size.name === choices.sizeName ? selectedRef : undefined}
            type="button"
            aria-pressed={size.name === choices.sizeName}
            onClick={() => onSelect(size)}
            className="min-w-0 rounded-md border border-border px-2 py-1.5 text-left text-xs text-foreground outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:bg-state-active"
          >
            <span className="block truncate font-medium">{size.name}</span>
            <span className="block text-2xs text-muted-foreground">
              {sizeLabel(size)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ImageChoice({
  choices,
  onSelect,
}: {
  choices: Choices;
  onSelect: (reference: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-foreground">Image</p>
      <Select
        value={choices.imageName}
        onValueChange={(name) => {
          const image = choices.images.find((entry) => entry.name === name);
          if (image !== undefined) onSelect(image.reference);
        }}
      >
        <SelectTrigger aria-label="Image" className="h-8">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.images.map(({ name }) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {choices.image === choices.defaultImage ? null : (
        <p className="text-xs text-muted-foreground">
          The sandbox starts more slowly, because only the default image has a
          warm template.
        </p>
      )}
    </div>
  );
}

function PublicPorts({
  ports,
  onChange,
}: {
  ports: number[];
  onChange: (ports: number[]) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    if (draft === null) return;
    try {
      if (draft.trim() !== "") onChange(addPort(ports, draft));
      setDraft(null);
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <div role="group" aria-label="Public ports" className="space-y-1.5">
      <p className="text-xs font-medium text-foreground">Public ports</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {ports.map((port) => (
          <span
            key={port}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border pl-2 pr-1 font-mono text-xs"
          >
            {port}
            <button
              type="button"
              aria-label={`Remove port ${port}`}
              onClick={() => onChange(ports.filter((other) => other !== port))}
              className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
            >
              <Icon name="X" className="size-3" />
            </button>
          </span>
        ))}
        {draft === null ? (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 font-normal"
            onClick={() => setDraft("")}
          >
            <Icon name="Plus" className="size-3" />
            Add port
          </Button>
        ) : (
          <Input
            autoFocus
            inputMode="numeric"
            aria-label="Port"
            placeholder="8080"
            className="h-7 w-20"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={add}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add();
            }}
          />
        )}
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Anyone on the internet can open a public port.
      </p>
    </div>
  );
}
