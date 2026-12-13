# boat-t3

Create a private Boat sandbox or reconnect to an existing one from T3 Code Desktop.
The host needs Python 3, OpenSSH and an authenticated Boat CLI. This command runs on
macOS and Linux. Use your own trusted Boat environment. Its repositories and
credentials follow your Boat settings.

## On the computer running T3 Code

From this directory, install the command in a directory on your PATH.

```sh
mkdir -p ~/.local/bin
install -m 700 boat-t3 ~/.local/bin/boat-t3
boat-t3 list
boat-t3 new studio large
```

Choose **Settings → Environments → Add environment → SSH** in T3 Code and enter
`boat-studio`. The [desktop app](https://t3.codes/docs/remote-access) installs its
runtime on first connection. Each fresh machine gets its own T3 identity.

- `boat-t3 new studio` uses the standard size. Other sizes are `small`, `large` and
  `xlarge`. Creation and running time can incur charges.
- `boat-t3 up studio` resumes the machine if needed, refreshes the SSH endpoint and
  checks login. Reconnect the existing desktop entry. You can also supply a sandbox
  ID or an exact quoted name. Use the printed alias for auto-generated names.
- `boat-t3 stop studio` requests a snapshot and shutdown. Check `boat-t3 list` for
  completion. Boat's snapshot retention limits apply.

The command captures the arguments Boat passes to OpenSSH for a no-op command.
It checks Boat's pinned host key and tests the route before publishing an alias
under `~/.ssh/boat-t3.d`. It adds one Include line to `~/.ssh/config`.
If provisioning succeeds but SSH fails, run `boat-t3 up` with the printed ID.
The sandbox can still be running.

## Inside a base sandbox

Running `boat-t3 up` from your computer prepares the installed helper automatically.
If you started a machine through Boat's dashboard, you can also run this on the box.

```sh
python3 ~/.local/bin/boat-t3 here
```

Boat delivers environment files without execute permission. This first run enables
the command, initializes the display name only when T3 settings are absent, and prints
the command to run on your computer. Afterward use `boat-t3 here` in a login shell.
A sandbox token may only see itself. Manage other machines from your signed-in host.
SSH aliases are local to the computer where you run `up`.

## Test and publish to Boat

Run the tests with Python 3.11 or later. They use temporary homes and mocked Boat
responses. Deploy from a trusted computer after checking the target environment.
The upgrade rolls out **all** pending base changes to its machines. Running boxes
receive the update immediately and stopped ones receive it on resume.

```sh
python3 -m unittest
boat env set-file base .local/bin/boat-t3 --from boat-t3
boat env upgrade base
```

The file is a copy of the script at deployment time. Repeat after changes.
Machines that opt out of environment files need manual installation.
