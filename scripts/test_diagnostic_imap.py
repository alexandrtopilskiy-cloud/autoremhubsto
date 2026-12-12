import base64
import importlib.util
import io
import json
import unittest
from contextlib import redirect_stdout
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import MagicMock, patch

spec = importlib.util.spec_from_file_location(
    "diagnostic_imap", Path(__file__).with_name("diagnostic-imap.py")
)
imap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(imap)


class DiagnosticImapTests(unittest.TestCase):
    def run_mail(self, overrides=None, pdf=True):
        message = EmailMessage()
        message["From"] = "diagnostic_report@verify.cnlaunch.com"
        message["Subject"] = "Test report.pdf"
        message.set_content("Synthetic report")
        if pdf:
            message.add_attachment(
                b"%PDF-test", maintype="application", subtype="pdf", filename="test.pdf"
            )

        client = MagicMock()
        client.select.return_value = ("OK", [])
        client.response.return_value = ("UIDVALIDITY", [b"42"])

        def uid(command, *args):
            if command == "search":
                return "OK", [b"10 11 12"]
            if args[1] == "(RFC822.SIZE)":
                return "OK", [b"1 (RFC822.SIZE 1000)"]
            return "OK", [(b"BODY", message.as_bytes())]

        client.uid.side_effect = uid
        config = {
            "host": "imap.example.com",
            "login": "test@example.com",
            "password": "synthetic",
            "afterUid": "10",
            "uidValidity": "42",
            "sources": [{
                "parser": "LAUNCH",
                "subjects": [".pdf"],
                "senders": ["diagnostic_report@verify.cnlaunch.com"],
            }],
        }
        config.update(overrides or {})
        output = io.StringIO()
        with patch.object(imap, "PublicIMAP") as connection, \
                patch.object(imap.sys, "stdin", io.StringIO(json.dumps(config))), \
                redirect_stdout(output):
            connection.return_value.__enter__.return_value = client
            imap.main()
        return json.loads(output.getvalue())

    def test_next_uid_and_pdf(self):
        result = self.run_mail()
        self.assertEqual(result["uid"], 11)
        self.assertEqual(result["source"], "LAUNCH")
        self.assertEqual(base64.b64decode(result["pdfs"][0]), b"%PDF-test")

    def test_retry_older_uid(self):
        self.assertEqual(self.run_mail({"retryUid": "10"})["uid"], 10)

    def test_changed_uid_validity(self):
        with self.assertRaisesRegex(RuntimeError, "UIDVALIDITY_CHANGED"):
            self.run_mail({"uidValidity": "41"})

    def test_missing_pdf(self):
        self.assertEqual(self.run_mail(pdf=False)["pdfs"], [])

    def test_unmatched_sender(self):
        result = self.run_mail({"sources": [{
            "parser": "LAUNCH", "subjects": [".pdf"], "senders": ["other@example.com"]
        }]})
        self.assertIsNone(result["source"])
        self.assertEqual(result["pdfs"], [])

    def test_cloud_failure_isolated(self):
        with patch.object(imap, "launch_pdf", side_effect=OSError("network")):
            self.assertEqual(self.run_mail(pdf=False)["pdfs"], [])


if __name__ == "__main__":
    unittest.main()
