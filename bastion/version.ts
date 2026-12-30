export const RECOMMENDED_BASTION_VERSION = "0.1.5";

const RELEASE = /^v\d+\.\d+\.\d+$/u;
const NO_VERSION = "v0.0.0";

export function describeOldBastion(version: string): string | null {
  if (!RELEASE.test(version)) return null;
  const order = version.localeCompare(
    `v${RECOMMENDED_BASTION_VERSION}`,
    "en",
    { numeric: true },
  );
  if (order >= 0) return null;
  const found =
    version === NO_VERSION
      ? "Your bastion does not report its version, so it can be old."
      : `Your bastion has the old version ${version.slice(1)}.`;
  return `${found} Change its image to index.unikraft.io/plugins/bb-bastion:${RECOMMENDED_BASTION_VERSION} to get the latest fixes.`;
}
