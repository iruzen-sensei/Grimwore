#!/usr/bin/env python3
"""Drive the desktop apk-host: install a real keiyoushi extension, then run
search -> getById -> chapters -> pages, printing each step's outcome."""
import json, os, shutil, subprocess, sys, time, urllib.request

APK = sys.argv[1]
PORT_FILE = "/tmp/host-port"
shutil.rmtree("/tmp/kei-host-data", ignore_errors=True)
os.makedirs("/tmp/kei-host-data", exist_ok=True)
open("/tmp/kei-host-token", "w").write("test-token")

# Start the host, with a thread draining its output to /tmp/host-out.log
LOG = open("/tmp/host-out.log", "w")
proc = subprocess.Popen(
    ["/home/z/my-project/hibiki/apk-host/build/install/apk-host/bin/apk-host",
     "--data", "/tmp/kei-host-data", "--token", "test-token"],
    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.PIPE, text=True)
import threading
def drain():
    for line in proc.stdout:
        LOG.write(line); LOG.flush()
threading.Thread(target=drain, daemon=True).start()
deadline = time.time() + 60
port = None
while time.time() < deadline:
    if proc.poll() is not None:
        LOG.close(); print(open("/tmp/host-out.log").read()[-3000:]); sys.exit(f"host died: {proc.returncode}")
    for _ in range(50):
        line = open("/tmp/host-out.log").read()
        if "READY" in line:
            port = line.split("READY")[1].split()[0]; break
    if port: break
    time.sleep(0.2)
if not port:
    LOG.close(); print(open("/tmp/host-out.log").read()[-3000:]); sys.exit("host never became ready")
print("host READY on", port)

def post(path, body):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}",
        data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "X-Hibiki-Token": "test-token"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        err_body = e.read().decode()
        print(f"[HTTP {e.code}] {err_body[:600]}")
        raise SystemExit(1)

# Serve the APK over localhost HTTP; the host downloads from a URL.
apk_url = "https://github.com/keiyoushi/extensions/releases/download/820900c-0/tachiyomi-all.achymanga-v1.6.1.apk"
print("\n== install from the real keiyoushi release URL ==")
print(json.dumps(post("/install", {"url": apk_url}), indent=1)[:400])

print("\n== describe ==")
import urllib.request as _u; d = json.load(_u.urlopen(_u.Request(f"http://127.0.0.1:{port}/extensions", headers={"X-Hibiki-Token": "test-token"})))
for src in d.get("sources", []):
    print("source:", src.get("id"), "|", src.get("name"), "| capabilities:", src.get("capabilities"))
for ext in d.get("extensions", []):
    print("extension:", ext.get("packageName"), "| error:", ext.get("error"))

# Find the manga source id
srcs = [s for s in d.get("sources", []) if str(s.get("id", "")).startswith("apkm:")]
if not srcs:
    print("\nNO MANGA SOURCE LOADED — checking host log"); sys.exit(1)
sid = srcs[0]["id"]; print("\n== search (popular) on", sid)
r = post(f"/source/{sid}/search", {"request": {"limit": 6, "offset": 0}})
items = r.get("items", []); print("titles:", len(items))
for t in items[:5]: print("  -", t.get("englishName") or t.get("originalName"), "|", t.get("id"))
if not items: sys.exit("SEARCH RETURNED NOTHING")
tid = items[0]["id"]
print("\n== getById", tid)
detail = post(f"/source/{sid}/getById", {"id": tid})
print("  ", (detail.get("englishName") or detail.get("originalName")), "|", detail.get("posterUrl"))
print("\n== getChapterList", tid)
ch = post(f"/source/{sid}/getChapterList", {"titleId": tid}).get("items", [])
print("chapters:", len(ch))
for c in ch[:3]: print("  -", c.get("title"), c.get("number"))
if ch:
    cid = ch[0]["id"]
    print("\n== getPageList", cid)
    pg = post(f"/source/{sid}/getPageList", {"titleId": tid, "chapterId": cid}).get("items", [])
    print("pages:", len(pg))
    for p in pg[:3]: print("  -", p.get("url")[:100])
print("\nALL STEPS OK")
