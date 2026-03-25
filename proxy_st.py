#!/usr/bin/env python3
"""
proxy_st.py — Proxy local CORS pour Space-Track API
====================================================
Space-Track bloque les requêtes navigateur directes (pas de CORS header +
auth par cookie de session). Ce proxy tourne en local et relaie les requêtes
en conservant les cookies de session côté serveur.

Usage :
    python3 proxy_st.py

Puis dans ORBITAL, ouvrir "🔑 API Keys" et entrer vos credentials Space-Track.
Le proxy tourne sur http://localhost:5001

Prérequis : Python 3.7+ (aucune librairie externe requise)
"""

import json
import http.cookiejar
import re
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.request import build_opener, HTTPCookieProcessor, Request
from urllib.error import HTTPError

PORT     = 5001
ST_BASE  = "https://www.space-track.org"
_jar     = http.cookiejar.CookieJar()
_opener  = build_opener(HTTPCookieProcessor(_jar))


def _cors_headers(handler):
    handler.send_header("Access-Control-Allow-Origin",  "*")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")


class ProxyHandler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):
        # Affiche uniquement les requêtes non-triviales
        if self.path != "/ping":
            print(f"[ST-proxy] {self.command} {self.path} → {args[1] if len(args)>1 else '?'}")

    def do_OPTIONS(self):
        self.send_response(204)
        _cors_headers(self)
        self.end_headers()

    def do_GET(self):
        if self.path == "/ping":
            self._json(200, {"status": "ok", "service": "space-track-proxy", "port": PORT})
            return

        # GPSJAM proxy — /gpsjam/YYYY-MM-DD  →  gpsjam.org/data/YYYY-MM-DD-h3_4.csv
        m = re.match(r"^/gpsjam/(\d{4}-\d{2}-\d{2})$", self.path)
        if m:
            self._gpsjam_request(m.group(1))
            return

        # CelesTrak proxy — /ct/{group}  →  celestrak.org/satcat/tle.php?GROUP={group}&FORMAT=TLE
        m = re.match(r"^/ct/([a-zA-Z0-9_-]+)$", self.path)
        if m:
            self._ct_request(m.group(1))
            return

        self._proxy_request("GET", None)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body   = self.rfile.read(length) if length else b""
        self._proxy_request("POST", body)

    def _proxy_request(self, method, body):
        target = ST_BASE + self.path
        ct     = self.headers.get("Content-Type", "application/x-www-form-urlencoded")
        try:
            req = Request(
                target,
                data    = body,
                headers = {
                    "Content-Type": ct,
                    "User-Agent":   "ORBITAL-STproxy/1.0",
                },
                method  = method,
            )
            with _opener.open(req, timeout=30) as resp:
                resp_body = resp.read()
                resp_ct   = resp.headers.get("Content-Type", "application/octet-stream")
                self.send_response(resp.status)
                _cors_headers(self)
                self.send_header("Content-Type",   resp_ct)
                self.send_header("Content-Length", str(len(resp_body)))
                self.end_headers()
                self.wfile.write(resp_body)

        except HTTPError as e:
            err_body = e.read()
            self.send_response(e.code)
            _cors_headers(self)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(err_body)

        except Exception as exc:
            msg = json.dumps({"error": str(exc)}).encode()
            self.send_response(502)
            _cors_headers(self)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(msg)

    def _ct_request(self, group):
        url = f"https://celestrak.org/satcat/tle.php?GROUP={group}&FORMAT=TLE"
        try:
            req = Request(url, headers={"User-Agent": "ORBITAL-proxy/1.0", "Accept": "text/plain,*/*"})
            with _opener.open(req, timeout=30) as resp:
                body = resp.read()
                self.send_response(200)
                _cors_headers(self)
                self.send_header("Content-Type",   "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                print(f"[CelesTrak] {group} — {len(body):,} bytes streamed")
        except HTTPError as e:
            self._json(e.code, {"error": f"celestrak.org returned {e.code}", "group": group})
        except Exception as exc:
            self._json(502, {"error": str(exc), "group": group})

    def _gpsjam_request(self, date):
        url = f"https://gpsjam.org/data/{date}-h3_4.csv"
        try:
            req = Request(url, headers={"User-Agent": "ORBITAL-proxy/1.0", "Accept": "*/*"})
            with _opener.open(req, timeout=60) as resp:
                body = resp.read()
                self.send_response(200)
                _cors_headers(self)
                self.send_header("Content-Type",   "text/csv; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("X-GPSJAM-Date",  date)
                self.send_header("X-GPSJAM-Size",  str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                print(f"[GPSJAM] {date} — {len(body):,} bytes streamed")
        except HTTPError as e:
            self._json(e.code, {"error": f"gpsjam.org returned {e.code}", "date": date})
        except Exception as exc:
            self._json(502, {"error": str(exc), "date": date})

    def _json(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        _cors_headers(self)
        self.send_header("Content-Type",   "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", PORT), ProxyHandler)
    print(f"")
    print(f"  🛰  Space-Track + GPSJAM CORS proxy — http://localhost:{PORT}")
    print(f"  ─────────────────────────────────────────────────")
    print(f"  Laissez ce terminal ouvert pendant l'utilisation.")
    print(f"  Ctrl+C pour arrêter.")
    print(f"")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Proxy arrêté.")
