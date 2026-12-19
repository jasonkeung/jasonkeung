import json
import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class BoatT3(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.enterContext(patch.dict(os.environ, HOME=tmp.name, BOAT_ID=""))
        self.main = runpy.run_path(str(Path(__file__).with_name("boat-t3")))["main"]
        self.box = dict(name="studio", id="bx_test", state="idle", environment="base")
        self.boxes = [self.box]
        self.calls = []
        self.enterContext(patch.dict(self.main.__globals__, boat=self.boat))
        (self.home / ".ssh/boat-t3.d").mkdir(parents=True)

    def boat(self, *args):
        self.calls.append(args)
        if args[0] == "list":
            return dict(pageInfo=dict(hasMore=False), sandboxes=self.boxes)
        if args[0] == "new":
            self.assertEqual(args[args.index("--environment") + 1], "base")
            self.assertEqual(args[args.index("--type") + 1], "default")
            self.assertEqual(args[args.index("--visibility") + 1], "private")
            seed = Path(args[-1].split("=", 1)[1])
            self.assertEqual(json.loads(seed.read_text()), dict(environmentName="studio"))
            return self.box
        if args == ("info", "self"):
            return dict(sandbox=self.box)
        if args != ("resume", "bx_test"):
            self.fail(args)

    def cli(self, *args):
        with patch.object(sys, "argv", ["boat-t3", *args]):
            self.main()

    def test_here_preserves_identity(self):
        os.environ["BOAT_ID"] = "bx_test"
        self.cli("here")
        settings = self.home / ".t3/userdata/settings.json"
        self.assertEqual(json.loads(settings.read_text()), {"environmentName": "studio"})
        settings.write_text('{"existing":true}')
        self.cli("here")
        self.assertEqual(settings.read_text(), '{"existing":true}')

    def test_duplicate(self):
        with self.assertRaisesRegex(SystemExit, "already used"):
            self.cli("new", "studio")

    def test_new_and_resume(self):
        self.boxes = []
        config = self.home / ".ssh/config"
        config.write_text("Host existing\n    User example\n")
        with (
            patch.dict(self.main.__globals__, route=lambda box, alias: f"# Boat sandbox {box}\nHost {alias}\n"),
            patch("subprocess.run") as run,
        ):
            self.cli("new", "studio", "standard", "--ssh")
            self.boxes = [dict(self.box, state="stopped")]
            self.cli("up", "bx_test", "--ssh")
            self.assertIn(("resume", "bx_test"), self.calls)
            self.assertIn("boat-t3", run.call_args_list[0].args[0][-1])
        self.assertEqual(config.read_text().count("Include"), 1)
        self.assertIn("Host existing", config.read_text())

    def test_unpinned_route_is_rejected(self):
        def fake(*args, env, **kwargs):
            Path(env["BOAT_T3_ARGS"]).write_text("-p\n22\nuser@example.org\ntrue\n")

        with patch("subprocess.run", fake), self.assertRaisesRegex(SystemExit, "pinned"):
            self.cli("up", "studio", "--ssh")
        self.assertFalse((self.home / ".ssh/config").exists())

    def test_connect_without_local_ssh_config(self):
        self.boxes = []
        with patch("subprocess.run") as run:
            run.return_value.stdout = "Waiting for approval."
            self.cli("new", "studio", "--ttl", "3600")
            self.assertIn("--ttl", self.calls[-1])
            self.assertEqual(self.calls[-1][self.calls[-1].index("--ttl") + 1], "3600")
            self.assertIn("setup", run.call_args.args[0][-1])
        self.assertFalse((self.home / ".ssh/config").exists())

    def test_setup_installs_and_requests_once(self):
        account = self.home / ".config/boat-t3/account"
        account.parent.mkdir(parents=True)
        account.write_text("user@example.org")
        t3 = self.home / ".local/bin/t3"
        with patch("subprocess.run") as run:
            run.return_value.stdout = '{"linked":false,"status":"expired"}'
            self.cli("setup")
            self.assertEqual(run.call_args_list[0].args[0][0], "curl")
            self.assertEqual(run.call_args.args[0], [t3, "connect", "--for", "user@example.org"])
            t3.parent.mkdir(parents=True)
            t3.touch()
            run.reset_mock()
            run.return_value.stdout = '{"linked":false,"status":"pending"}'
            self.cli("setup")
            self.assertEqual(run.call_args.args[0], [t3, "connect", "request", "status"])
            run.return_value.stdout = '{"linked":true}'
            self.cli("setup")
            self.assertEqual(run.call_args.args[0], [t3, "connect", "status"])
            self.assertFalse(any("--for" in call.args[0] for call in run.call_args_list))
