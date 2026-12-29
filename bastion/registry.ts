import type { FetchLike } from "./transport";

const REGISTRY = "index.unikraft.io";
const MANIFEST_TYPES =
  "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json";

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

export async function pinImage(
  reference: string,
  ukcToken: string,
  fetch: FetchLike = (input, init) => globalThis.fetch(input, init),
): Promise<string | null> {
  // The request sends the Unikraft Cloud token, and another registry must not
  // get it.
  if (!reference.startsWith(`${REGISTRY}/`)) return reference;
  const [name = "", pinned] = reference.slice(REGISTRY.length + 1).split("@");
  const colon = name.lastIndexOf(":");
  const repository = colon === -1 ? name : name.slice(0, colon);
  const tag = colon === -1 ? "latest" : name.slice(colon + 1);
  // The platform cannot pull a reference that has both a tag and a digest.
  const withDigest = (digest: string) => `${REGISTRY}/${repository}@${digest}`;
  if (pinned !== undefined) return withDigest(pinned);

  const response = await fetch(
    `https://${REGISTRY}/v2/${repository}/manifests/${tag}`,
    {
      method: "HEAD",
      headers: { accept: MANIFEST_TYPES, authorization: `Basic ${ukcToken}` },
    },
  );
  if (response.status === 404) return null;
  const digest = response.headers.get("docker-content-digest");
  if (!response.ok || digest === null) {
    throw new RegistryError(
      `${REGISTRY} returned HTTP ${response.status} for ${reference}.`,
    );
  }
  return withDigest(digest);
}
