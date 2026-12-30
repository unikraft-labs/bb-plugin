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

The plugin needs bb 0.51 or later.

## Set up

Open **Settings → Plugins → Unikraft Cloud Sandbox**, then:

1. Make a token in the [Unikraft Cloud console](https://console.unikraft.cloud),
   under **Settings → API keys** of your organization.
2. Paste it into **Unikraft Cloud token**.
3. Select a **Metro**, the place where your sandboxes run.

The plugin then starts the bastion. The page shows **Ready** when you can start a
thread. The same on the command line:

```sh
bb plugin config unikraft-cloud set ukcToken <token>
bb plugin config unikraft-cloud set ukcMetro fra
bb unikraft-cloud status
```

`status` must show the bastion `ready` and the tunnel `connected`.

## Settings

Each other setting has a default. Change it on the same page, or with
`bb unikraft-cloud settings set <key> <value>`. The command
`bb unikraft-cloud settings show` prints the keys and the values.

| Setting | Key | Default | Notes |
| --- | --- | --- | --- |
| Sizes | `sizes`, `defaultSize` | Small (1 vCPU, 2 GiB), Standard (2 vCPU, 4 GiB), Large (4 vCPU, 8 GiB) | The sizes that a new thread can use. The default is Standard. |
| Images | `images`, `defaultImage` | `community/bb-sandbox-base` | The default image is Debian with Node.js, Python, git, GitHub CLI, a C compiler, Codex and Pi. See [Your own image](#your-own-image) for another one. An image needs a glibc dynamic loader and `/bin/sh`. If the image has no `git`, `curl`, TLS roots or Claude Code CLI, the sandbox uses those of the sandbox ROM. |

These are under **Advanced**:

| Setting | Key | Default | Notes |
| --- | --- | --- | --- |
| Environment variables | `env` | none | Each sandbox gets them. The command line takes a JSON object. |
| Prepare commands | `prepare` | none | Shell commands, one on each line. They run one time in each new sandbox, before its first turn. |
| Sleep after | `cooldownMs` | 5 seconds | How long a sandbox waits after the last activity. The command line takes milliseconds. |
| Delete a stopped sandbox after | `ttl` | `168h` | A duration in hours or minutes. |
| Another metro | `otherMetro` | none | For a metro that is not in the list. It replaces the one that you selected. |
| Sandbox ROM | `sandboxRom` | the ROM for this bb version | The bastion [changes to a new ROM](#updates-of-the-bastion) by itself. |
| Bastion image | `bastionImage` | `index.unikraft.io/plugins/bb-bastion:latest` | The bastion [changes to a new image](#updates-of-the-bastion) by itself. |
| Your own bastion | `mode`, `bastionUrl`, `bastionToken` | the plugin makes one | See [Your own bastion](#your-own-bastion). |

A change to a sandbox setting [restarts the bastion](#updates-of-the-bastion).

### Your own image

If your threads need tools that the default image does not have, make an image
from a Dockerfile. Select **Images → Make your own image** on the settings page,
or run:

```sh
bb unikraft-cloud image
```

Both show the same steps, with your organization in the commands:

1. Get a Dockerfile to start from with
   `bb unikraft-cloud image dockerfile > Dockerfile`, and add your tools to it.
2. Build and publish the image with Docker and the
   [Unikraft CLI](https://unikraft.com/docs/cli/overview). Keep `--arch x86_64`,
   also on a Mac with Apple silicon, because the public metros do not run arm64
   images.
3. Add it with `bb unikraft-cloud image add "My image" <image>`. Add `--default`
   to use it for each new thread.

You can also ask an agent in bb to do this. The plugin tells it how.

Use a new tag for each build. With the same tag, a new sandbox can still get the
old image. To change to the new tag, run `image add` again with the same name.

The Dockerfile starts `FROM` the default image. It cannot start `FROM` an image
that you made with `unikraft build`, so keep your Dockerfile and change that.

### Settings of an earlier version

Earlier versions had all settings in one form. The first start of this version
moves them, and then the form shows only the token and the metro. The size that
you had stays the default size. If you change settings in a script, use
`bb unikraft-cloud settings set` in place of `bb plugin config`.

These settings do not exist now: the size of the bastion, the timeout of the
prepare commands, the template switch, and the listen port of a sandbox.

### Your own bastion

To use a bastion that you deployed, select **Advanced → Your own bastion → Use
your own**, then enter its URL and its token. The plugin then needs no Unikraft
Cloud token. Your bastion sets the image, the environment variables and the
prepare commands, so the page hides those settings.

One bastion serves one bb server. Give each bb server its own bastion.

The plugin does not update your own bastion. If the bastion is old, the settings
page and `bb unikraft-cloud status` show the version to change to. Wait until no
sandbox runs, because a restart cuts its connection. Then change the image and
restart the bastion, with your metro and instance name in place of
`fra/my-bastion`:

```sh
unikraft instances edit fra/my-bastion \
  --set image=index.unikraft.io/plugins/bb-bastion:0.1.5
unikraft instances restart fra/my-bastion
```

The bastion keeps its URL and its token. If you build the bastion image, set the
build argument `VERSION`, such as `v0.1.5`. Without it, the bastion does not
report its version, and the message stays.

## Server routes

A sandbox reaches this server through the bastion and the plugin's tunnel, at
`http://127.0.0.1:7443`. That address answers only inside a sandbox, so the
plugin does not give it to other machines.

The order of the routes under **Settings → Machines** does not matter to a
sandbox, and bb connect is not necessary for it.

The bastion hides the other routes from a sandbox, because a sandbox that uses
one does not go through the bastion and cannot sleep between turns. This needs
bastion 0.1.3 or later. A sandbox from before that version can keep a route that
it already knows, so delete it and start a new one.

`bb connect expose` does not work for a port in a sandbox. Add a public port when
you start the thread instead.

## Updates of the bastion

The plugin restarts the bastion that it made when its settings, its image or its
sandbox ROM are old. It does this only when no sandbox starts or runs. Until
then, `bb unikraft-cloud status` and the settings page show that an update
waits. The restart takes a few seconds. The bastion keeps its URL, and sandboxes
in standby wake as before.

A sandbox keeps the settings and the ROM that it started with, so only new
sandboxes get the new ones.

**Settings.** A change applies within a minute when no sandbox runs. This is
true for each sandbox setting, and for a new Unikraft Cloud token of the same
organization.

**Metro or organization.** If you select another metro, or enter a token of
another organization, the plugin starts a bastion there. It deletes the old
bastion only if that bastion has no sandboxes.

**Bastion image.** The plugin looks for a new image every five minutes. The
default tag is `latest`, so the bastion changes to each new version. To stay on
one version, set the bastion image to its tag, such as
`index.unikraft.io/plugins/bb-bastion:0.1.4`.

**Sandbox ROM.** The sandbox ROM holds bb and the agent tools that a sandbox
starts with. The plugin looks for a new ROM every five minutes. It finds one
after a bb update, or when the ROM is built again under the same tag. The ROM
for a new bb version can come up to a day after that version. Until then, the
bastion keeps the ROM that it has.

The plugin can look only on `index.unikraft.io`. When you build an image or a
ROM again under the same tag in another registry, stop and start the bastion.

## First thread

Start a new thread and select **Unikraft Cloud Sandbox** in the environment
picker. The menu next to it shows the size and the image of the sandbox, such as
`Standard · Default`. A change in this menu applies to that thread only.

| Option | Effect |
| --- | --- |
| Size | One of the sizes in the settings. |
| Image | The image that the sandbox starts from. Only the default image has a warm template, so a thread on another image starts more slowly. The first start of an image in a metro can take a few minutes. |
| Public ports | Anyone on the internet can open a public port. |

A public port gives the sandbox a Unikraft Cloud service group and, with it, a
public hostname. Unikraft Cloud generates that hostname and it does not
follow from the sandbox's name, so read it from the settings page or from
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
Unikraft Cloud console once the organization is known. The context row above the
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
| The page says that another bb started the bastion | The bastion in this metro has the token of another bb server, or of an earlier install of this plugin. To use it here, stop it and start it again. To leave it alone, select another metro. |
| The page says that Unikraft Cloud refused the token | The token expired, or somebody deleted it. Make a new one in the console and paste it. |
| The row says another bb server took the bastion's tunnel | Two bb servers use the same bastion URL and token, and a bastion serves one bb server. The server that lost the tunnel stops using it. Give each bb server its own bastion, or press **Start bastion** on the server that should keep this one. |
| A change to your own image does not show | The new build has the same tag as the old one. Build it with a new tag, and add it again with the same name. |
| A thread fails with a git error | The sandbox base image has no `git`. |
| A thread has no agent CLI | The ROM's fallback CLI should cover it; check `bb plugin logs unikraft-cloud` and the sandbox ROM setting. |
| `status` reports a ROM is missing | No ROM is published for this bb version. Set **Advanced → Sandbox ROM** to one that exists. |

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
