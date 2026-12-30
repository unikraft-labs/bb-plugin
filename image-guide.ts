import { DEFAULT_IMAGE } from "./configuration";

export const DEFAULT_IMAGE_CONTENTS =
  "Debian with Node.js, Python, git, GitHub CLI, a C compiler, Codex and Pi.";

export const STARTER_DOCKERFILE = `# The default sandbox image:
# ${DEFAULT_IMAGE_CONTENTS}
# Each sandbox also has Claude Code.
# If you use another image, it must have glibc. Alpine does not work.
FROM ${DEFAULT_IMAGE.reference}

# Add your own tools below. To add Go, remove the # from the next three lines:
# RUN apt-get update \\
#   && apt-get install --yes --no-install-recommends golang-go \\
#   && rm -rf /var/lib/apt/lists/*
`;

export const UNIKRAFT_CLI_URL = "https://unikraft.com/docs/cli/overview";

export interface ImageCommands {
  image: string;
  build: string;
}

export function imageCommands(org: string | null): ImageCommands {
  const name = `${org ?? "YOUR_ORGANIZATION"}/bb-sandbox:v1`;
  return {
    image: `index.unikraft.io/${name}`,
    build: `unikraft build . --arch x86_64 --output ${name}`,
  };
}

export function formatImageGuide(org: string | null): string {
  const { image, build } = imageCommands(org);
  return `Make your own sandbox image

Do this when your threads need tools that the default image does not have.
You need Docker and the Unikraft CLI: ${UNIKRAFT_CLI_URL}
Run \`unikraft login\` one time.

1. In an empty folder, get a Dockerfile to start from. It uses the default
   image, which has Node.js, Python, git, Codex and Pi. Add your tools at the
   end of the file.

   bb unikraft-cloud image dockerfile > Dockerfile

2. Build the image and publish it.

   ${build}

   Use a new tag for each build, such as v2. With the same tag, a sandbox can
   still get the old image.

3. Add the image to the new-thread menu. Add --default to use it for each new
   thread.

   bb unikraft-cloud image add "My image" ${image}
`;
}
