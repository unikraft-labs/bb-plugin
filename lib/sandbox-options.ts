import type { Size } from "./sizes";

export interface SandboxOptions {
  vcpus?: number;
  memoryMb?: number;
  image?: string;
  ports: number[];
}

const MAX_PORTS = 16;

export function parseSandboxOptions(value: unknown): SandboxOptions {
  if (typeof value !== "object" || value === null) return { ports: [] };
  const { vcpus, memoryMb, image, ports } = value as Record<string, unknown>;
  return {
    ...(typeof vcpus === "number" ? { vcpus } : {}),
    ...(typeof memoryMb === "number" ? { memoryMb } : {}),
    ...(typeof image === "string" ? { image } : {}),
    ports: Array.isArray(ports)
      ? ports.filter((port) => typeof port === "number")
      : [],
  };
}

export function submissionFor({ ports, ...rest }: SandboxOptions) {
  const value = ports.length === 0 ? rest : { ...rest, ports };
  return Object.keys(value).length === 0 ? null : value;
}

export function sizeOf(options: SandboxOptions, fallback: Size): Size {
  return {
    vcpus: options.vcpus ?? fallback.vcpus,
    memoryMb: options.memoryMb ?? fallback.memoryMb,
  };
}

export function addPort(ports: number[], raw: string): number[] {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Enter a port from 1 to 65535.");
  }
  if (ports.includes(port)) throw new Error(`Port ${port} is in the list.`);
  if (ports.length === MAX_PORTS) {
    throw new Error(`A sandbox can have ${MAX_PORTS} public ports.`);
  }
  return [...ports, port];
}
