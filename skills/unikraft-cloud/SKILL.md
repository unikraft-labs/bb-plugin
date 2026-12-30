---
name: unikraft-cloud
description: Inspect and control the Unikraft Cloud bastion and the per-thread sandboxes it manages with the `bb unikraft-cloud` CLI. Use when asked about the Unikraft Cloud plugin's state, when a thread on Unikraft Cloud will not start, or when someone wants to start, stop, or clean up the bastion and its sandboxes, or needs a sandbox image with more tools.
---

# Unikraft Cloud

Threads started on the **Unikraft Cloud Sandbox** environment row each run in
their own Unikraft Cloud microVM — a *sandbox* — that scales to zero between
turns. A service called the *bastion* owns those sandboxes and relays their
traffic to this bb server. The `bb unikraft-cloud` command is the same surface
as the plugin's settings page: everything below can be done from either.

## Commands

| Command | Effect |
| --- | --- |
| `bb unikraft-cloud status` | What is configured, bastion health, tunnel state, sandbox counts. |
| `bb unikraft-cloud settings show` | Each setting of the sandboxes and the bastion, with its key. |
| `bb unikraft-cloud settings set <key> <value>` | Change one setting. `sizes`, `images` and `env` take JSON. |
| `bb unikraft-cloud image guide` | The steps to make a sandbox image, with the person's organization in the commands. |
| `bb unikraft-cloud image dockerfile` | Print a Dockerfile to start from. |
| `bb unikraft-cloud image add <name> <image> [--default]` | Add an image to the new-thread menu. A name that is there already gets the new image. |
| `bb unikraft-cloud bastion start` | Create the bastion, or wait for the person's own bastion. The bastion builds the sandbox template when it starts. |
| `bb unikraft-cloud bastion stop` | Delete the bastion. Sandboxes stay in standby. |
| `bb unikraft-cloud sandbox list` | List every sandbox with its state, size and the URL of every port it publishes. |
| `bb unikraft-cloud sandbox show <thread-id>` | Show the state, size and published URLs of the sandbox serving one thread, and its console link. bb's machine line under the input shows the short name of the same sandbox (`btngfu6amd` for `bbx-thr-btngfu6amd`), and its state sits in the context row above the composer. |
| `bb unikraft-cloud sandbox delete-all --yes` | Delete every sandbox and its filesystem. Without `--yes`, the command deletes nothing and exits with 1. |
| `bb unikraft-cloud template warm [--force]` | Ask the bastion to build the sandbox template ahead of the first thread. The command returns at once with the template state, and the build continues in the background; read it with `status`. `--force` builds the template again. |

Every command accepts `--json` and prints one JSON value on stdout, which is
what to use when the output is going to be parsed. When a command fails, that
value is `{ "ok": false, "error": { "code", "message", "hint" } }`.
`bb unikraft-cloud <command> --help` lists the options of a command.

## Reading the status

```
bb unikraft-cloud status
```

- `configured` lists the settings that are still missing. Settings live in
  Settings → Plugins → Unikraft Cloud Sandbox. On the command line, the token
  and the metro are in `bb plugin config unikraft-cloud`, and all other settings
  are in `bb unikraft-cloud settings`.
- `bastion` is empty until the bastion has been started.
- `org` is the organization that the console links use. The plugin reads it from
  the Unikraft Cloud token, or from the `ukcOrg` setting if the person has their
  own bastion.
- `ready` is the bastion's own health check.
- `update` shows only when the bastion waits to restart with changed settings,
  a new image or a new sandbox ROM. It restarts by itself when no sandbox starts
  or runs. If the person has their own bastion, `update` shows that the bastion
  is old. The plugin does not update that bastion. When no sandbox runs, change
  its image with `unikraft instances edit <metro>/<name> --set image=<image>`,
  then run `unikraft instances restart <metro>/<name>`.
- `tunnel` must be `connected` before a thread can start: it is the connection
  the bastion uses to reach this bb server.

A thread refuses to start while any of those is unmet, and the environment
picker shows the same reason.

## Sizes and images

`sizes` and `images` hold what a new thread can use, and `defaultSize` and
`defaultImage` hold the names of the defaults. A set replaces the full list, so
read the list first and send it back with the change:

```sh
bb unikraft-cloud settings show --json
bb unikraft-cloud settings set sizes '[{"name":"Standard","vcpus":2,"memoryMb":4096},{"name":"Huge","vcpus":8,"memoryMb":16384}]'
bb unikraft-cloud settings set defaultSize Huge
```

## Making an image

When someone wants sandboxes with more tools, run `bb unikraft-cloud image guide`
and follow its steps. It prints the commands with the correct organization.

- Start from `bb unikraft-cloud image dockerfile > Dockerfile`, and add the tools
  at the end. It starts `FROM` the default image, which has Debian, Node.js,
  Python, git, GitHub CLI, a C compiler, Codex and Pi. Each sandbox already has
  bb and Claude Code. Another image must have glibc: Alpine does not work.
- A Dockerfile cannot start `FROM` an image that the person made with
  `unikraft build`, so keep the Dockerfile in a repository and change it there.
- Use a new tag for each build. With the same tag, a new sandbox can still get
  the old image.
- `unikraft build` needs Docker and `unikraft login`. Keep `--arch x86_64`, also
  on an ARM machine. The public metros do not run arm64 images: the sandbox stops
  with "image pull failed".
- Run `image add` with the same name to change to a new tag. Ask before you use
  `--default`, because it changes the image of each new thread.

## Preparing a sandbox

The `prepare` setting holds shell commands, one per line. They run once inside
every new sandbox before its first turn. The sandbox already has the Claude Code
CLI; use `prepare` for extra tools a project needs. A sandbox's writable layer
does not survive a stop, so the commands run per sandbox rather than once in the
template.

## Per-thread sandbox options

The menu beside the **Unikraft Cloud Sandbox** row in the new-thread environment
picker sets the size, the image and the public ports of that thread alone. They
are persisted with the thread's machine selection, as JSON. A key that is absent
uses the default:

```json
{ "vcpus": 2, "memoryMb": 8192, "image": "ubuntu:latest", "ports": [8080] }
```

- `image` — another image cannot be cloned from the warm template, so the
  thread starts slower than one on the configured image. The first start of an
  image in a metro can take a few minutes.
- `ports` — each port is published to the Internet on the public port of the
  same number, which gives the sandbox a public hostname. Port 80 is served
  over HTTP and everything else over HTTPS, so port 8080 is reached at
  `https://<generated>.<metro>.unikraft.app:8080`. Unikraft Cloud generates
  that hostname and it does not follow from the sandbox's name, so read the
  URLs from `sandbox show <thread-id>` once the sandbox exists, or from the
  menu beside the sandbox's state in the context row above the composer.

There is no flag for these: a thread is created with them in the picker, and
they cannot be changed afterwards without a new thread.

## Order of operations

1. Set the Unikraft Cloud token and the metro. The plugin then starts the
   bastion by itself.
2. Wait until `bb unikraft-cloud status` shows `ready` and `connected`.
3. Start a thread on the **Unikraft Cloud Sandbox** row.

## Cautions

- `bastion stop` deletes the bastion instance only. Threads whose sandboxes are
  in standby cannot run until it is started again.
- Do not restart the bastion after a bb update, a new bastion version or a
  change to a setting. The plugin restarts it when no sandbox starts or runs.
  To see if it did, look for `Restarting the bastion` in
  `bb plugin logs unikraft-cloud`.
- `sandbox delete-all` is destructive and irreversible: it deletes the
  filesystem of every sandbox, including ones with live threads. Ask before
  you run it with `--yes`.
- Deleting a single sandbox is bb's job, not this command's: archive or delete
  the thread and bb removes its machine.
