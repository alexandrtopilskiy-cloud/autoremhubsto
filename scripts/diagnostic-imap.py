import base64
import email
import email.utils
import imaplib
import json
import ssl
import sys
from email import policy

MAX_MESSAGE = 36 * 1024 * 1024
MAX_PDF = 24 * 1024 * 1024

def main():
    cfg = json.load(sys.stdin)
    with imaplib.IMAP4_SSL(cfg["host"], int(cfg.get("port", 993)), ssl_context=ssl.create_default_context(), timeout=20) as client:
        client.login(cfg["login"], cfg["password"])
        status, _ = client.select("INBOX", readonly=True)
        if status != "OK":
            raise RuntimeError("SELECT_FAILED")
        status, data = client.uid("search", None, "ALL")
        if status != "OK":
            raise RuntimeError("SEARCH_FAILED")
        validity = client.response("UIDVALIDITY")[1][0].decode("ascii")
        if cfg.get("uidValidity") and cfg["uidValidity"] != validity:
            raise RuntimeError("UIDVALIDITY_CHANGED")
        cursor = int(cfg.get("afterUid", 0))
        for uid in [u for u in data[0].split() if int(u) > cursor][:1]:
            status, meta = client.uid("fetch", uid, "(RFC822.SIZE)")
            if status != "OK":
                raise RuntimeError("FETCH_FAILED")
            import re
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
            print(json.dumps({"uid": int(uid), "uidValidity": validity, "subject": subject, "sender": sender, "source": matches[0]["parser"] if len(matches) == 1 else None, "pdfs": attachments}), flush=True)

if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("IMAP_READ_FAILED", file=sys.stderr)
        sys.exit(1)
