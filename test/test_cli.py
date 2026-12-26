"""The parts of the CLI that decide what leaves the computer, and where it goes."""
import importlib.machinery
import importlib.util
import io
import json
import os
import struct
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path

sys.dont_write_bytecode = True
SCRIPT = str(Path(__file__).parent.parent / "skill/easylink/bin/easylink")
loader = importlib.machinery.SourceFileLoader("easylink_cli", SCRIPT)
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(cli)


class CliTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.warnings = io.StringIO()
        redirect = redirect_stderr(self.warnings)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def test_sends_the_token_only_over_https(self):
        self.assertEqual(cli.check_url("links.example.com"), "https://links.example.com")
        self.assertEqual(cli.check_url("https://links.example.com/mcp"), "https://links.example.com")
        self.assertEqual(cli.check_url("http://localhost:8787"), "http://localhost:8787")
        for address in ("http://links.example.com", "ftp://x.com", "https://"):
            with self.assertRaises(SystemExit):
                cli.check_url(address)

    def test_reads_settings_from_the_file_then_the_environment(self):
        cli.CONFIG_FILE = self.folder / "config.json"
        for name in ("EASYLINK_URL", "EASYLINK_TOKEN"):
            os.environ.pop(name, None)
        with self.assertRaises(SystemExit):
            cli.settings()
        cli.CONFIG_FILE.write_text(json.dumps({"url": "https://a.example", "token": "t"}))
        self.assertEqual(cli.settings(), ("https://a.example", "t"))
        os.environ["EASYLINK_URL"] = "https://b.example"
        self.addCleanup(os.environ.pop, "EASYLINK_URL")
        with self.assertRaises(SystemExit):  # The token saved for one site never goes to another.
            cli.settings()

    def test_uploads_only_local_media_that_the_document_shows(self):
        (self.folder / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 8 + struct.pack(">II", 640, 480))
        (self.folder / "secret.txt").write_text("x")
        text, uploads = cli.prepare_markdown("![a](shot.png) ![b](secret.txt) `![c](shot.png)` ![d](https://x.com/y.png)", self.folder)
        self.assertEqual(text, "![a](a/1-shot.png) ![b](secret.txt) `![c](shot.png)` ![d](https://x.com/y.png)")
        self.assertEqual([path.name for path in uploads], ["shot.png"])
        self.assertIn("secret.txt", self.warnings.getvalue())
        self.assertEqual(cli.measure(self.folder / "shot.png"), [640, 480])

    def test_keeps_scripts_outside_the_page_folder_out(self):
        page = self.folder / "page"
        page.mkdir()
        (self.folder / "outside.js").write_text("1")
        (page / "inside.js").write_text("2")
        html = cli.Inliner('<script src="../outside.js"></script><script src="inside.js"></script>', page).result()
        self.assertIn('src="../outside.js"', html)
        self.assertIn('src="data:text/javascript', html)

    def test_embeds_every_size_of_a_picture(self):
        for name in ("a.png", "b.png"):
            (self.folder / name).write_bytes(b"x")
        html = cli.Inliner('<img src="a.png" srcset="a.png 1x, b.png 2x"><source srcset="a.png 100w,https://x.com/c.png 1.5x">', self.folder).result()
        data = "data:image/png;base64,eA=="
        self.assertEqual(html, f'<img src="{data}" srcset="{data} 1x, {data} 2x"><source srcset="{data} 100w,https://x.com/c.png 1.5x">')


if __name__ == "__main__":
    unittest.main()
