export const STARTER_DOCKERFILE = String.raw`# syntax=docker/dockerfile:1

ARG NODE_VERSION=24

# If you change this image, the new one must have glibc, apt and npm.
# Alpine does not work, because it has no glibc.
FROM node:$NODE_VERSION-trixie-slim

ARG CODEX_VERSION=latest
ARG PI_VERSION=latest
ARG PNPM_VERSION=latest

# gh comes from the apt repository of GitHub, because the version in Debian is
# old. Codex uses bubblewrap to isolate the commands that it runs.
RUN set -eux; \
    apt-get update; \
    apt-get install --yes --no-install-recommends ca-certificates curl; \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /usr/share/keyrings/githubcli.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list; \
    apt-get update; \
    apt-get install --yes --no-install-recommends \
      bubblewrap \
      build-essential \
      gh \
      git \
      jq \
      less \
      openssh-client \
      procps \
      python3 \
      python3-venv \
      ripgrep \
      unzip \
      xz-utils; \
    rm -rf /var/lib/apt/lists/*

# Each sandbox already has bb and Claude Code, so you do not need them here.
RUN set -eux; \
    npm install --global \
      "@openai/codex@$CODEX_VERSION" \
      "@earendil-works/pi-coding-agent@$PI_VERSION" \
      "pnpm@$PNPM_VERSION"; \
    codex --version; \
    pi --version; \
    pnpm --version; \
    rm -rf /root/.codex /root/.npm /tmp/*

ENV LANG=C.UTF-8

WORKDIR /root

# Add your own tools below. To add Go, remove the # from the next three lines:
# RUN apt-get update \
#   && apt-get install --yes --no-install-recommends golang-go \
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

1. In an empty folder, get a Dockerfile to start from. It has Node.js, Python,
   git, Codex and Pi. Add your tools at the end of the file.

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
