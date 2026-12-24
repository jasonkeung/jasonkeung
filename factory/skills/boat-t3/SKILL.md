---
name: boat-t3
description: Create, resume, connect, stop, or troubleshoot ephemeral Boat dev sandboxes for T3 Code using `boat-t3` and T3 Connect (or local SSH fallback). Use whenever the user asks to spin up a Boat box, add a Boat sandbox to T3 Code across clients, reconnect/resume/stop a Boat environment, check a pending T3 Connect approval code, or update the `base` Boat environment's T3 auto-install hook.
---

# Boat + T3 Code

Manage private Boat sandboxes wired into T3 Code via `boat-t3` (`projects/boat-t3/boat-t3` in `jasonkeung/jasonkeung`).

The `base` Boat environment includes a non-blocking startup hook (`python3 "$HOME/.local/bin/boat-t3" setup`) that automatically installs `t3` on fresh boxes and submits a T3 Connect approval request for the configured account email. Approving once in T3 Connect adds the box across all signed-in T3 clients.

## 1. Prerequisites

1. Verify `boat` is installed and authenticated (`boat status`). Never print or expose credential files or tokens. If unauthenticated, ask the user to run `boat login`.
2. Verify `boat-t3` is installed (`command -v boat-t3` or `~/.local/bin/boat-t3`). If missing on this machine:
   - From a local `jasonkeung` checkout:
     ```sh
     mkdir -p ~/.local/bin
     install -m 700 projects/boat-t3/boat-t3 ~/.local/bin/boat-t3
     ```
   - Or without a local checkout (requires authenticated `gh`):
     ```sh
     mkdir -p ~/.local/bin
     gh api -H 'Accept: application/vnd.github.raw+json' \
       repos/jasonkeung/jasonkeung/contents/projects/boat-t3/boat-t3 > ~/.local/bin/boat-t3.tmp \
       && install -m 700 ~/.local/bin/boat-t3.tmp ~/.local/bin/boat-t3 \
       && rm -f ~/.local/bin/boat-t3.tmp
     ```

## 2. Common operations

### List sandboxes

```sh
boat-t3 list
```

Prints `name`, `id`, `type`, and `state` (including stopped boxes).

### Create a new ephemeral dev box

```sh
boat-t3 new <name> [small|standard|large|xlarge] [--ttl SECONDS] [--environment NAME] [--ssh]
```

- `<name>` must be lowercase letters, digits, or hyphens (`[a-z0-9][a-z0-9-]{0,48}`).
- Default size is `standard`; default environment is `base`. Larger sizes (`large`, `xlarge`) bill at higher rates—match what the user asked for and note higher billing when relevant.
- Pass `--ttl` in seconds for ephemeral boxes when requested (for example, `--ttl 21600` for 6 hours).
- On `base` (without `--ssh`), `boat-t3 new` runs remote `boat-t3 setup`, which installs `t3` if absent and prints a T3 Connect verification code.
- **Hand off approval clearly:** give the user the verification code and tell them to approve it once in **T3 account menu → T3 Connect** on any signed-in client.
- After the user confirms approval, verify with `boat-t3 up <name>` and confirm T3 Connect reports the tunnel is connected.

### Resume, reconnect, or check approval code

```sh
boat-t3 up <name-or-id>
```

- Resumes a `stopped` box, checks an already-linked T3 Connect tunnel, or displays the existing pending verification code (useful for boxes created from the Boat dashboard or if setup was interrupted).
- If setup fails by name, retry with the sandbox ID (`bx_...`).

### Local SSH fallback (single machine)

Use `--ssh` when the user wants a local SSH alias in T3 Code Desktop or is using an environment without `~/.config/boat-t3/account`:

```sh
boat-t3 up <name-or-id> --ssh
```

Then direct the user to **T3 Code → Settings → Environments → Add environment → SSH** with the printed `boat-<name>` alias.

### Stop or delete a box

- **Stop (keeps snapshot and T3 identity):**
  ```sh
  boat-t3 stop <name-or-id>
  ```
  Verify snapshot completion with `boat-t3 list`. Never run `stop` from inside the same Boat sandbox.
- **Delete (destructive):** only delete when the user explicitly asks (`boat delete <id> --yes`). Cancel any pending approval request first if needed (`boat ssh <id> '~/.local/bin/t3 connect request cancel'`), and remind the user to remove retired hosts from T3 Connect.

## 3. Maintaining the `base` Boat environment

Never store T3 credentials, machine IDs, or `~/.t3` state in a Boat environment template, and never fork a signed-in sandbox disk to create a new T3 host—each fresh box must mint its own T3 identity.

After editing `projects/boat-t3/boat-t3`:

```sh
python3 -m unittest discover -s projects/boat-t3
boat env set-file base .local/bin/boat-t3 --from projects/boat-t3/boat-t3
```

For first-time setup of a trusted personal environment, also set the verified T3 Connect account email and configure a non-blocking repo setup script (`python3 "$HOME/.local/bin/boat-t3" setup`):

```sh
printf '%s\n' '<verified-t3-email>' | boat env set-file base .config/boat-t3/account
```

Inspect pending environment changes (`boat env info base`) before running `boat env upgrade base`, and update the local helper with `install -m 700 projects/boat-t3/boat-t3 ~/.local/bin/boat-t3`.

## 4. Troubleshooting

- **Inside a Boat sandbox (`$BOAT_ID` set):** run `boat-t3 setup` to install/check T3 Connect locally, or `boat-t3 here` to seed the display name for SSH fallback.
- **T3 access revoked on a box:** re-authorize with `boat ssh <id> '~/.local/bin/t3 connect'` (interactive) or approve the device flow shown in its output.
- **Non-`base` environment:** `boat-t3` defaults to local SSH mode unless `~/.config/boat-t3/account` and the setup hook are also configured on that environment.
