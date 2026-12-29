# bb-plugin-unikraft-cloud

Run bb threads in Unikraft Cloud sandboxes that scale to zero.

The plugin adds one row, **Unikraft Cloud Sandbox**, to bb's new-thread
environment picker. Every thread started there gets its own Unikraft
Cloud microVM — a *sandbox* — with the project checked out on it. Between
turns the sandbox freezes and costs nothing; the next message wakes it.

The plugin never talks to a sandbox directly. It talks to the **bastion**, a
service on Unikraft Cloud that owns sandbox lifecycle and sits between each
sandbox's bb host daemon and this bb server. The plugin can create that bastion
itself (**managed** mode) or be pointed at one you run (**external** mode). One
outbound WebSocket from the plugin to the bastion — the tunnel — is what lets a
bastion on the public internet reach a bb server on a laptop.

Licensed BSD-3-Clause.

## Install

```sh
bb plugin install <path-or-git-url>
```

From a clone:

```sh
npm install
bb plugin install .
```

## Settings

Settings → Plugins → Unikraft Cloud Sandbox, or
`bb plugin config unikraft-cloud`.

| Setting | Default | Notes |
| --- | --- | --- |
| Mode | `managed` | `managed` creates the bastion; `external` uses yours. |
| Unikraft Cloud token | — | Required in managed mode. Stored as a secret. |
| Metro | — | The metro the bastion and its sandboxes run in, e.g. `fra`. |
| Organisation | from the token | The organisation console links point at. Managed mode reads it from the Unikraft Cloud token; set it by hand in external mode, or when the token names another organisation. |
| Bastion URL | — | Filled in by managed mode; required in external mode. |
| Bastion token | generated | Bearer token for the bastion's control API. Secret. |
| Bastion image | `index.unikraft.io/plugins/bb-bastion:latest` | Applies after you stop and start the bastion. |
| Bastion vCPUs / memory | 1 / 1024 MiB | Applies after you stop and start the bastion. |
| Sandbox base image | `debian:latest` | Any image with a glibc dynamic loader and `/bin/sh`; `git`, `curl`, TLS roots and the Claude Code CLI come from the plugin ROM when the image lacks them, and the image's own copies win when present. |
| Sandbox ROM | derived | Empty selects the ROM published for this bb version. The bastion [changes to a new ROM](#updates-of-the-bastion) by itself. |
| Sandbox vCPUs / memory | 1 / 4096 MiB | Overridable per thread. |
| Sandbox environment | `{}` | A JSON object added to every sandbox. |
| Sandbox prepare commands | empty | Shell commands, one per line, run once in every new sandbox before its first turn. The base image already ships the Claude Code CLI. |
| Sandbox prepare timeout | `5m` | A Go duration bounding those commands. |
| Scale-to-zero cooldown | 5000 ms | How long a sandbox idles before freezing. |
| Sandbox lifetime | `168h` | A stopped sandbox is deleted after this. |
| Warm a sandbox template | on | Builds a template so the first thread starts fast. |
| Sandbox listen port | 7443 | The loopback port a sandbox's daemon dials. |

bb shows these settings as a form on the plugin page. Secret fields are
write-only. In managed mode, if the bastion token is empty, the plugin makes a
new one. A change to a sandbox setting [restarts the
bastion](#updates-of-the-bastion).

## Server routes

A sandbox reaches this server through the bastion and the plugin's tunnel, at
`http://127.0.0.1:<listen port>`. That address answers only inside a sandbox, so
the plugin does not give it to other machines.

The order of the routes under **Settings → Machines** does not matter to a
sandbox, but bb needs one working route to enroll it. bb 0.50 and earlier try
only the default machine access. If a sandbox cannot enroll there, choose
**Unikraft Cloud** in **Settings → Machines**.

The bastion hides the other routes from a sandbox, because a sandbox that uses
one does not go through the bastion and cannot sleep between turns. This needs
bastion 0.1.3 or later. A sandbox from before that version can keep a route that
it already knows, so delete it and start a new one.

`bb connect expose` does not work for a port in a sandbox. Add the port under
**Exposed ports** when you start the thread instead.

## Start the bastion

From the settings section press **Start bastion**, or:

```sh
bb unikraft-cloud bastion start
bb unikraft-cloud status
```

`status` must show the bastion `ready` and the tunnel `connected`. The same
information is on the settings section, with the list of sandboxes.

One bastion serves one bb server. In external mode, give each bb server its
own bastion URL and token.

## Updates of the bastion

In managed mode, the plugin restarts the bastion when its settings or its
sandbox ROM are old. It does this only when no sandbox starts or runs. Until
then, `bb unikraft-cloud status` and the settings section show that an update
waits. The restart takes a few seconds. The bastion keeps its URL, and sandboxes
in standby wake as before.

A sandbox keeps the settings and the ROM that it started with, so only new
sandboxes get the new ones.

**Settings.** A change applies within a minute when no sandbox runs. This is
true for each sandbox setting, for the template and the listen port, and for a
new Unikraft Cloud token of the same organisation. A new bastion image, bastion
size or bastion token applies only after you run
`bb unikraft-cloud bastion stop`, then `bb unikraft-cloud bastion start`.

**Sandbox ROM.** The sandbox ROM holds bb and the agent tools that a sandbox
starts with. The plugin looks for a new ROM every five minutes. It finds one
after a bb update, or when the ROM is built again under the same tag. The ROM
for a new bb version can come up to a day after that version. Until then, the
bastion keeps the ROM that it has.

The plugin can look only on `index.unikraft.io`. When you build a ROM again
under the same tag in another registry, stop and start the bastion.

## First thread

Start a new thread and pick **Unikraft Cloud Sandbox** in the environment
picker. The cog next to the row opens the sandbox options, which apply to that
thread only; every field left empty keeps the configured default.

| Option | Effect |
| --- | --- |
| Image | The image the sandbox boots from. Another image cannot be cloned from the warm template, so the thread starts slower. |
| vCPU, Memory | The size of the sandbox. |
| Exposed ports | Each port added with **+** is published to the Internet on the public port of the same number. |

An exposed port gives the sandbox a Unikraft Cloud service group and, with it,
a public hostname. Unikraft Cloud generates that hostname and it does not
follow from the sandbox's name, so read it from the settings section or from
`bb unikraft-cloud sandbox show <thread-id>`, which print one URL per port once
the sandbox exists. Port 80 is served over HTTP and every other port over HTTPS,
as the platform requires, on the public port of the same number:
`https://<generated>.<metro>.unikraft.app:8080`.

A sandbox that publishes a port carries a menu beside its state pill in the
context row above the composer. The menu lists every published port as
`<hostname>:<port>`. Each one opens over HTTPS.

bb shows a short form of the instance name as the name of the machine. For the
instance `bbx-thr-btngfu6amd`, the machine line under the input reads
`Unikraft Cloud (btngfu6amd)`. The short name links to the instance in the
Unikraft Cloud console once the organisation is known. The context row above the
composer carries a pill with the sandbox's state.

A sandbox that you create without a thread, such as with `bb environment create`,
is named after the first 8 characters of its UUID: `Unikraft Cloud (ec699ee2)`.
It has no link and no pill. To find its instance, run
`bb unikraft-cloud sandbox list`.

`bb unikraft-cloud sandbox show <thread-id>` prints the state and the link of a
thread's sandbox on the command line.

bb owns the sandbox from there: archiving or deleting the thread deletes its
sandbox. Stopping the bastion leaves sandboxes in standby; **Delete all
sandboxes** removes them and their filesystems.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The picker row says setup is required | A setting is missing; the message names it. |
| The row says the bastion is not ready | The bastion is not started, or its health check fails. Run `bb unikraft-cloud status`. |
| The row says there is no tunnel | The plugin cannot reach the bastion's `/v1/tunnel`. Check the bastion URL and token. |
| The row says another bb server took the bastion's tunnel | Two bb servers use the same bastion URL and token, and a bastion serves one bb server. The server that lost the tunnel stops using it. Give each bb server its own bastion, or press **Start bastion** on the server that should keep this one. |
| A thread fails with a git error | The sandbox base image has no `git`. |
| A thread has no agent CLI | The ROM's fallback CLI should cover it; check `bb plugin logs unikraft-cloud` and the sandbox ROM setting. |
| `status` reports a ROM is missing | No ROM is published for this bb version. Set the Sandbox ROM setting to one that exists. |

Plugin logs: `bb plugin logs unikraft-cloud`.

## Development

```sh
npm install
npm run typecheck
npx vitest run
bb plugin build
```

`bastion/api/` is generated from the bastion's OpenAPI specification and is
never edited by hand; `bastion/api/README.md` records the regeneration recipe.
