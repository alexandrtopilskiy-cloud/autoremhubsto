import base64
import email
import email.utils
import imaplib
import json
import ssl
import socket
import ipaddress
import sys
import re
import html
import urllib.parse
import urllib.request
import http.client
from email import policy

MAX_MESSAGE = 36 * 1024 * 1024
MAX_PDF = 24 * 1024 * 1024

def public_addresses(host, port):
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not addresses or any(
        not ipaddress.ip_address(a[4][0]).is_global
        or ipaddress.ip_address(a[4][0]).is_multicast
        or ipaddress.ip_address(a[4][0]).is_reserved
        for a in addresses
    ):
        raise ValueError("NON_PUBLIC_HOST")
    return addresses

class PublicIMAP(imaplib.IMAP4_SSL):
    def _create_socket(self, timeout):
        if self.port != 993 or not re.fullmatch(r"[a-zA-Z0-9.-]{1,253}", self.host) or "." not in self.host:
            raise ValueError("INVALID_HOST")
        addresses = public_addresses(self.host, self.port)
        family, kind, proto, _, address = addresses[0]
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(timeout)
            sock.connect(address)
            return self.ssl_context.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise

class PublicHTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        family, kind, proto, _, address = public_addresses(self.host, self.port)[0]
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(self.timeout)
            sock.connect(address)
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise

class PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(PublicHTTPSConnection, req, context=self._context)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def launch_pdf(msg):
    urls = set()
    for part in msg.walk():
        if part.get_content_type() not in ("text/plain", "text/html"):
            continue
        body = html.unescape(part.get_content())
        for url in re.findall(r'https://[^\s<>"\']+', body):
            parsed = urllib.parse.urlsplit(url)
            if parsed.hostname == "usglfile.dbscar.com" and parsed.netloc.lower() == "usglfile.dbscar.com" and not parsed.fragment:
                urls.add(url)
    if len(urls) != 1:
        return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect(), PublicHTTPSHandler(context=ssl.create_default_context()))
    with opener.open(urllib.request.Request(next(iter(urls)), headers={"Accept": "application/pdf"}), timeout=20) as response:
        if response.status != 200:
            return None
        data = response.read(MAX_PDF + 1)
        if len(data) <= MAX_PDF and data.startswith(b"%PDF-"):
            return base64.b64encode(data).decode("ascii")
    return None

def main():
    cfg = json.load(sys.stdin)
    with PublicIMAP(cfg["host"], int(cfg.get("port", 993)), ssl_context=ssl.create_default_context(), timeout=20) as client:
        client.login(cfg["login"], cfg["password"])
        status, _ = client.select("INBOX", readonly=True)
        if status != "OK":
            raise RuntimeError("SELECT_FAILED")
        if cfg.get("checkOnly"):
            print("OK", flush=True)
            return
        status, data = client.uid("search", None, "ALL")
        if status != "OK":
            raise RuntimeError("SEARCH_FAILED")
        validity = client.response("UIDVALIDITY")[1][0].decode("ascii")
        if cfg.get("uidValidity") and cfg["uidValidity"] != validity:
            raise RuntimeError("UIDVALIDITY_CHANGED")
        cursor = int(cfg.get("afterUid", 0))
        retry_uid = cfg.get("retryUid")
        if retry_uid is not None:
            if not cfg.get("uidValidity") or int(retry_uid) <= 0:
                raise ValueError("INVALID_RETRY_UID")
            selected = [u for u in data[0].split() if int(u) == int(retry_uid)]
        else:
            selected = [u for u in data[0].split() if int(u) > cursor][:1]
        for uid in selected:
            status, meta = client.uid("fetch", uid, "(RFC822.SIZE)")
            if status != "OK":
                raise RuntimeError("FETCH_FAILED")
            size = re.search(rb"RFC822.SIZE (\d+)", b" ".join(x for x in meta if isinstance(x, bytes)))
            if not size or int(size.group(1)) > MAX_MESSAGE:
                print(json.dumps({"uid": int(uid), "uidValidity": validity, "error": "MESSAGE_SIZE_LIMIT"}), flush=True)
                continue
            status, parts = client.uid("fetch", uid, "(BODY.PEEK[])")
            if status != "OK":
                raise RuntimeError("FETCH_FAILED")
            raw = next(x[1] for x in parts if isinstance(x, tuple))
            msg = email.message_from_bytes(raw, policy=policy.default)
            subject = str(msg.get("Subject", ""))
            sender = email.utils.parseaddr(str(msg.get("From", "")))[1].casefold()
            attachments = []
            matches = [s for s in cfg["sources"] if any(p.casefold() in subject.casefold() for p in s["subjects"] if p) and sender in [a.casefold() for a in s["senders"]]]
            if len(matches) == 1:
                for part in msg.walk():
                    if part.is_multipart():
                        continue
                    payload = part.get_payload(decode=True)
                    if payload and payload.startswith(b"%PDF-") and len(payload) <= MAX_PDF:
                        attachments.append(base64.b64encode(payload).decode("ascii"))
                if not attachments and matches[0]["parser"] == "LAUNCH" and sender == "diagnostic_report@verify.cnlaunch.com":
                    try:
                        pdf = launch_pdf(msg)
                    except (OSError, ValueError):
                        pdf = None
                    if pdf:
                        attachments.append(pdf)
            print(json.dumps({"uid": int(uid), "uidValidity": validity, "subject": subject, "sender": sender, "source": matches[0]["parser"] if len(matches) == 1 else None, "pdfs": attachments}), flush=True)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("IMAP_READ_FAILED", file=sys.stderr)
        sys.exit(1)
