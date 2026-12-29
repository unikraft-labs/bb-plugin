const MACHINE_LINE_PREFIX = "Unikraft Cloud ";
const LINK_ATTRIBUTE = "data-ukc-console";
const MACHINE_LINE_PATTERN =
  /^Unikraft Cloud (?:\(([a-z0-9-]+)\)|sandbox (bbx-[a-z0-9-]+))$/u;
const THREAD_PREFIX_PATTERN = /^bbx-(?:thr-)?/u;
const UUID_PATTERN =
  /^(?:.*-)?([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const SHOW_TEXT = 0x4;

type ConsoleUrlLookup = (shortName: string) => string | null;

export function shortInstanceName(instanceName: string): string {
  return instanceName
    .trim()
    .replace(THREAD_PREFIX_PATTERN, "")
    .replace(UUID_PATTERN, "$1");
}

export function machineName(instanceName: string): string {
  const name = shortInstanceName(instanceName);
  return name === "" ? "Unikraft Cloud sandbox" : `Unikraft Cloud (${name})`;
}

export function shortNameFrom(text: string): string | null {
  const match = MACHINE_LINE_PATTERN.exec(text.trim());
  const name = match?.[1] ?? match?.[2];
  return name === undefined ? null : shortInstanceName(name);
}

function renderedUrl(element: Element): string | null {
  return (
    element
      .querySelector(`a[${LINK_ATTRIBUTE}]`)
      ?.getAttribute("href") ?? null
  );
}

function render(element: Element, shortName: string, url: string | null): void {
  if (url === null) {
    element.textContent = machineName(shortName);
    return;
  }
  const document = element.ownerDocument;
  const link = document.createElement("a");
  link.setAttribute(LINK_ATTRIBUTE, "");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className =
    "font-mono underline underline-offset-2 hover:text-foreground";
  link.textContent = shortName;
  element.replaceChildren(
    document.createTextNode("Unikraft Cloud ("),
    link,
    document.createTextNode(")"),
  );
}

function decorateElement(
  element: Element,
  urlFor: ConsoleUrlLookup,
): boolean {
  const text = element.textContent ?? "";
  const shortName = shortNameFrom(text);
  if (shortName === null) return false;
  const url = urlFor(shortName);
  if (text.trim() === machineName(shortName) && renderedUrl(element) === url) {
    return false;
  }
  render(element, shortName, url);
  return true;
}

function machineLines(root: Node): Set<Element> {
  const elements = new Set<Element>();
  const add = (node: Node) => {
    if (!(node.nodeValue ?? "").includes(MACHINE_LINE_PREFIX)) return;
    if (node.parentElement !== null) elements.add(node.parentElement);
  };
  if (root.nodeType === root.TEXT_NODE) {
    add(root);
    return elements;
  }
  const document = root.ownerDocument ?? (root as unknown as Document);
  const walker = document.createTreeWalker(root, SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    add(node);
  }
  return elements;
}

export function decorateTree(root: Node, urlFor: ConsoleUrlLookup): number {
  let changed = 0;
  for (const element of machineLines(root)) {
    if (decorateElement(element, urlFor)) changed += 1;
  }
  return changed;
}
