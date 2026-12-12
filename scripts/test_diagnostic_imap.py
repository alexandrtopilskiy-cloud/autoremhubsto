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

    def test_public_address_filter(self):
        for address in ("127.0.0.1", "10.0.0.1", "169.254.169.254", "224.0.0.1", "::1", "fc00::1"):
            with self.subTest(address=address), patch.object(
                imap.socket, "getaddrinfo", return_value=[(2, 1, 6, "", (address, 443))]
            ):
                with self.assertRaisesRegex(ValueError, "NON_PUBLIC_HOST"):
                    imap.public_addresses("example.com", 443)

    def test_mixed_dns_answers_rejected(self):
        addresses = [(2, 1, 6, "", (ip, 443)) for ip in ("8.8.8.8", "127.0.0.1")]
        with patch.object(imap.socket, "getaddrinfo", return_value=addresses):
            with self.assertRaisesRegex(ValueError, "NON_PUBLIC_HOST"):
                imap.public_addresses("example.com", 443)

    def test_https_pins_address_and_preserves_tls_hostname(self):
        address = ("8.8.8.8", 443)
        context = MagicMock()
        connection = imap.PublicHTTPSConnection("usglfile.dbscar.com", timeout=20, context=context)
        with patch.object(imap.socket, "getaddrinfo", return_value=[(2, 1, 6, "", address)]) as dns, \
                patch.object(imap.socket, "socket") as factory:
            connection.connect()
            dns.assert_called_once()
            factory.return_value.connect.assert_called_once_with(address)
            context.wrap_socket.assert_called_once_with(
                factory.return_value, server_hostname="usglfile.dbscar.com"
            )

    def test_cloud_link_rejects_other_hosts(self):
        for url in ("https://example.com/report.pdf", "https://usglfile.dbscar.com.evil.example/report.pdf",
                    "https://usglfile.dbscar.com:444/report.pdf", "https://user@usglfile.dbscar.com/report.pdf"):
            message = EmailMessage()
            message.set_content(url)
            with self.subTest(url=url), patch.object(imap.urllib.request, "build_opener") as opener:
                self.assertIsNone(imap.launch_pdf(message))
                opener.assert_not_called()


if __name__ == "__main__":
    unittest.main()
