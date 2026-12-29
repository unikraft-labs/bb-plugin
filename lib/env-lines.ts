export function formatEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([name, value]) => `${name}=${needsQuotes(value) ? JSON.stringify(value) : value}`)
    .join("\n");
}

function needsQuotes(value: string): boolean {
  return value !== value.trim() || value.includes("\n") || value.startsWith('"');
}

export function parseEnv(text: string): Record<string, string> {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return Object.fromEntries(lines.map(parseLine));
}

function parseLine(line: string): [name: string, value: string] {
  const [, name, value] = /^([^\s=]+)\s*=\s*(.*)$/u.exec(line) ?? [];
  if (name === undefined || value === undefined) {
    throw new Error(`Write each variable as NAME=value. This line is different: ${line}`);
  }
  return [name, unquote(value)];
}

function unquote(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : value;
  } catch {
    return value;
  }
}
