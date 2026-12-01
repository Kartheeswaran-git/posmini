"""License generator for Rajamani Rice Mill POS (vendor-side only).

This folder is NOT part of the POS build. Keep private_key.pem secret and
backed up: whoever has it can issue licenses; if it is lost, no new licenses
can be issued for installed copies.

    python3 licensor/licensor.py init
        Creates private_key.pem and prints the public key to paste into
        LICENSE_PUBLIC_KEY in backend/app.py.

    python3 licensor/licensor.py issue --customer "Shop name" --days 365
    python3 licensor/licensor.py issue --customer "Shop name" --expires 2027-12-31

A license is valid from the day it is issued until the end of its expiry day.
All dates are GMT (UTC).

    python3 licensor/licensor.py serve
        Same as issue, from a browser form at http://127.0.0.1:8790 (this computer only).

A license file is base64url(JSON payload) + "." + base64url(ECDSA P-256 /
SHA-256 signature). The POS verifies the signature with the public key, so
the file cannot be edited (e.g. to extend the date) without the private key.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import html
import secrets
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

PRODUCT = "rajamani-pos"  # must match LICENSE_PRODUCT in backend/app.py
HERE = Path(__file__).resolve().parent
PRIVATE_KEY = HERE / "private_key.pem"


def gmt_today() -> date:
    return datetime.now(timezone.utc).date()


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def init() -> None:
    if PRIVATE_KEY.exists():
        raise SystemExit(f"{PRIVATE_KEY} already exists. Delete it only if you really want a new key; "
                         "licenses issued with the old key will stop working once app.py gets the new public key.")
    key = ec.generate_private_key(ec.SECP256R1())
    PRIVATE_KEY.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    PRIVATE_KEY.chmod(0o600)
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    print(f"Private key saved to {PRIVATE_KEY} (keep it secret, back it up).\n")
    print("Paste this into LICENSE_PUBLIC_KEY in backend/app.py:\n")
    print(public)


def make_license(customer: str, expires: date) -> tuple[str, str]:
    """Return (license text, suggested file name)."""
    if expires < gmt_today():
        raise ValueError("Expiry date must be today or later (GMT)")
    key = serialization.load_pem_private_key(PRIVATE_KEY.read_bytes(), password=None)
    payload = {
        "product": PRODUCT,
        "id": secrets.token_hex(8),
        "customer": customer,
        "issued": gmt_today().isoformat(),
        "expires": expires.isoformat(),
    }
    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    signature = key.sign(body, ec.ECDSA(hashes.SHA256()))  # type: ignore[union-attr]
    slug = re.sub(r"[^A-Za-z0-9]+", "-", customer).strip("-") or "license"
    return f"{b64(body)}.{b64(signature)}\n", f"{slug}-{expires.isoformat()}.lic"


def save_license(customer: str, expires: date, out: Path | None = None) -> tuple[str, str, Path]:
    text, name = make_license(customer, expires)
    out = out or HERE / "issued" / name
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="ascii")
    return text, name, out


def issue(customer: str, expires: date, out: Path | None) -> None:
    try:
        _, _, out = save_license(customer, expires, out)
    except ValueError as error:
        raise SystemExit(str(error))
    print(f"License for {customer}: valid until {expires} (GMT)\nSaved to {out}")


PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rajamani POS Licensor</title><style>
body{{font:15px system-ui,sans-serif;background:#f4f5f8;color:#1d2330;display:grid;place-items:center;min-height:100vh;margin:0}}
form{{background:#fff;border:1px solid #dde1e8;border-radius:10px;padding:28px;width:min(380px,90vw);display:grid;gap:14px}}
h1{{font-size:20px;margin:0}}p{{margin:0;color:#5b6475;font-size:13.5px}}label{{display:grid;gap:6px;font-weight:600;font-size:13.5px}}
input,button{{font:inherit;padding:10px 12px;border:1px solid #c9ceda;border-radius:6px}}
button{{background:#d32f2f;border-color:#d32f2f;color:#fff;font-weight:650;cursor:pointer}}.error{{color:#b3261e}}
</style></head><body><form method="post" action="/issue">
<h1>Issue a POS license</h1><p>Valid from today until the expiry date. Downloads a .lic file to give to the customer; a copy is kept in licensor/issued/.</p>{error}
<label>Customer / shop name<input name="customer" required value="{customer}"></label>
<label>Expiry date (last valid day, GMT)<input name="expires" type="date" required min="{today}" value="{expires}"></label>
<button>Generate license file</button></form></body></html>"""


class LicensorPage(BaseHTTPRequestHandler):
    def log_message(self, *_: object) -> None:
        return

    def send(self, body: bytes, content_type: str, extra: dict[str, str] | None = None, status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def form(self, customer: str = "", expires: str = "", error: str = "", status: int = 200) -> None:
        expires = expires or (gmt_today() + timedelta(days=364)).isoformat()
        page = PAGE.format(customer=html.escape(customer), today=gmt_today().isoformat(), expires=html.escape(expires),
                           error=f'<p class="error">{html.escape(error)}</p>' if error else "")
        self.send(page.encode("utf-8"), "text/html; charset=utf-8", status=status)

    def do_GET(self) -> None:
        self.form()

    def do_POST(self) -> None:
        fields = parse_qs(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode("utf-8"))
        customer, expires = ((fields.get(name) or [""])[0].strip() for name in ("customer", "expires"))
        try:
            if not customer:
                raise ValueError("Enter the customer name")
            text, name, out = save_license(customer, date.fromisoformat(expires))
        except ValueError as error:
            return self.form(customer, expires, str(error), status=400)
        print(f"Issued {out}")
        self.send(text.encode("ascii"), "application/octet-stream", {"Content-Disposition": f'attachment; filename="{name}"'})


def serve(port: int) -> None:
    server = HTTPServer(("127.0.0.1", port), LicensorPage)  # loopback only: never reachable from the network
    print(f"Licensor running at http://127.0.0.1:{port}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init", help="create the signing key pair")
    issue_cmd = commands.add_parser("issue", help="create a .lic file")
    issue_cmd.add_argument("--customer", required=True)
    period = issue_cmd.add_mutually_exclusive_group(required=True)
    period.add_argument("--days", type=int, help="license length in days, counting today")
    period.add_argument("--expires", type=date.fromisoformat, help="last valid day, YYYY-MM-DD")
    issue_cmd.add_argument("--out", type=Path)
    serve_cmd = commands.add_parser("serve", help="issue licenses from a browser page")
    serve_cmd.add_argument("--port", type=int, default=8790)
    args = parser.parse_args()

    if args.command == "init":
        init()
        return
    if not PRIVATE_KEY.exists():
        raise SystemExit("No private key yet. Run: python3 licensor/licensor.py init")
    if args.command == "serve":
        serve(args.port)
        return
    if args.days is not None and args.days < 1:
        raise SystemExit("--days must be at least 1")
    expires = args.expires or gmt_today() + timedelta(days=args.days - 1)
    issue(args.customer, expires, args.out)


if __name__ == "__main__":
    main()
