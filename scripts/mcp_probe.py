"""Talks to higgscraft-mcp over stdio like an MCP client (initialize, tools/list, tools/call)."""
import json, subprocess, sys, threading, queue, time

exe = sys.argv[1]
raw = sys.argv[2] if len(sys.argv) > 2 else "[]"
calls = json.load(open(raw[1:], encoding="utf-8")) if raw.startswith("@") else json.loads(raw)
proc = subprocess.Popen([exe], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
q = queue.Queue()

def pump_err():
    for line in proc.stderr:
        print("  [stderr]", line.rstrip(), flush=True)
threading.Thread(target=pump_err, daemon=True).start()

def pump():
    for line in proc.stdout:
        line = line.strip()
        if line:
            q.put(json.loads(line))
threading.Thread(target=pump, daemon=True).start()

nid = [0]
def request(method, params=None, notify=False):
    msg = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        msg["params"] = params
    if not notify:
        nid[0] += 1
        msg["id"] = nid[0]
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()
    if notify:
        return None
    while True:
        r = q.get(timeout=1500)
        if r.get("id") == msg["id"]:
            return r
        print("  [notification]", json.dumps(r)[:300], flush=True)

r = request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "probe", "version": "1"}})
print("initialize:", json.dumps(r)[:400])
request("notifications/initialized", {}, notify=True)
r = request("tools/list")
tools = [t["name"] for t in r["result"]["tools"]]
print("tools:", tools)
for c in calls:
    name = c["name"]
    print(f"\n>>> tools/call {name} {json.dumps(c.get('arguments', {}))[:300]}")
    t0 = time.time()
    r = request("tools/call", {"name": name, "arguments": c.get("arguments", {})})
    res = r.get("result", {})
    text = res.get("content", [{}])[0].get("text", "")
    print(f"<<< ({time.time()-t0:.1f}s) isError={res.get('isError')}")
    print(text[:3000])
proc.stdin.close()
proc.wait(timeout=10)
