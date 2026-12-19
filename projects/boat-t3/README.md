# boat-t3

Create a private development box from a saved Boat environment. With the startup
hook below, every new `base` box installs T3 Code and asks to join your T3 Connect
account, including boxes created from the Boat dashboard.

## From any Mac or Linux host

Use Python 3, OpenSSH and an authenticated Boat CLI. From this directory run

```sh
mkdir -p ~/.local/bin
install -m 700 boat-t3 ~/.local/bin/boat-t3
boat-t3 new studio large --ttl 21600
```

Open your account menu → **T3 Connect** on any signed-in client. Match the code
and approve the new machine once. Other clients signed into that account add it
automatically unless disabled or removed on that client. For a dashboard box,
run `boat-t3 up studio` to see its code. T3 account host limits apply.
See [T3 remote access](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md).

- `boat-t3 list` shows names and IDs, including stopped boxes.
- `boat-t3 new studio` uses the standard size and Boat's default lifetime. Other
  sizes are `small`, `large` and `xlarge`. Creation and runtime may incur charges.
  Use `--environment NAME` to choose another saved environment (SSH mode).
- `boat-t3 up studio` resumes a stopped box, checks access and reuses a pending
  request. Use the exact name or sandbox ID. If setup fails, retry with the ID.
- `boat-t3 stop studio` requests a snapshot and shutdown. Check `boat-t3 list`
  for completion. Boat snapshot retention limits apply. Stopping keeps the T3
  identity. Remove retired hosts from your T3 account when done.

## Configure base once

Use only a trusted personal environment. Keep T3 credentials and machine IDs
out of the template. Set the verified email carefully. Whoever approves from
that account gains control of new machines.

```sh
python3 -m unittest
boat env set-file base .local/bin/boat-t3 --from boat-t3
printf '%s\\n' 'you@example.com' | boat env set-file base .config/boat-t3/account
```

In Boat → Environment → base → GitHub repositories, set the non-blocking
[setup script](https://docs.boat.dev/setup.md) for one repository to run

```sh
python3 "$HOME/.local/bin/boat-t3" setup
```

Keep any existing setup commands. Enable repository cloning and secret files.
The hook runs at startup, including resume. It uses the official T3 installer
when the CLI is absent, then runs `t3 connect --for` with the saved email.
Each fresh machine gets its own identity. A fork of a signed-in disk can copy
its identity, so create fresh boxes from the environment.

After edits, upload the helper again. Review **all** pending base changes
before running `boat env upgrade base` to update existing boxes. Running boxes
receive files immediately. Use `boat-t3 up NAME` to run setup now. Stopped boxes
pick it up on resume. Boxes that opt out of environment files skip this setup.

## Agent skill

An agent skill lives at [`.agents/skills/boat-t3/SKILL.md`](../../.agents/skills/boat-t3/SKILL.md).
Agents working in this repo pick it up automatically. To use it from any repo on
a machine, copy it into your global skills directory:

```sh
mkdir -p ~/.agents/skills/boat-t3
cp ../../.agents/skills/boat-t3/SKILL.md ~/.agents/skills/boat-t3/SKILL.md
```

## Local SSH fallback

Use `boat-t3 up studio --ssh` to refresh a local alias. In T3 Code Desktop
choose **Settings → Environments → Add environment → SSH** and enter
`boat-studio`. The alias is local to that computer. This also works with older
base environments without an account file. The helper checks Boat's pinned
host key before saving a route under `~/.ssh/boat-t3.d` and adding one Include
line to `~/.ssh/config`. Use the printed alias for auto-generated names.
