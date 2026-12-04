"""Exercise the installed Windows Kilo runtime with two loopback-only model fixtures.
Requires Python 3.10+ standard library, Windows PowerShell and an existing kilo.exe.
No corporate provider configuration is used. Each run gets new files, credentials and sessions.
"""
import argparse
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import struct
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from urllib.request import Request, build_opener, ProxyHandler
import zlib

KIT = Path(__file__).resolve().parents[1]
OPENER = build_opener(ProxyHandler({}))
ROUTES = {"A": ("lab-a", "text-demo"), "B": ("lab-b", "vision-demo")}
ROLES = {"web": "B", "vision": "B", "api": "A", "review": "B"}
ROUNDS = 4
def check(ok, message):
    if not ok:
        raise RuntimeError(message)

def json_call(base, path, obj=None, timeout=18):
    payload = None if obj is None else json.dumps(obj).encode()
    request = Request(base + path, data=payload, headers={"Content-Type":"application/json"})
    with OPENER.open(request, timeout=timeout) as response:
        return json.load(response)

def tool(name, **args):
    return (name, args)

def png(rgb):
    def chunk(tag, part):
        return struct.pack(">I",len(part)) + tag + part + struct.pack(">I",zlib.crc32(tag + part))
    header = struct.pack(">IIBBBBB",24,24,8,2,0,0,0)
    pixels = (b"\0" + bytes(rgb)*24)*24
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR",header) + chunk(b"IDAT",zlib.compress(pixels)) + chunk(b"IEND",b"")

def image_bytes(messages):
    result = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            for part in content:
                if part.get("type") == "image_url":
                    url = part.get("image_url",{}).get("url","")
                    check(url.startswith("data:image/png;base64,"), "Unexpected image representation")
                    result.append(base64.b64decode(url.split(",",1)[1], validate=True))
    return result

def receipt(text):
    return sorted(set(re.findall(r"\bEV-[A-Z0-9-]+", text)))

class LocalProviderServer(ThreadingHTTPServer):
    request_queue_size = 96

class Fixture:
    def __init__(self, root, count):
        self.root, self.count = root, count
        self.lock = threading.RLock()
        self.calls, self.servers, self.errors = [], [], []
        self.roles = ["vision" if i == 0 else ("api" if i % 2 else "web") for i in range(count)]
        self.colors = tuple(secrets.randbelow(256) for _ in range(3))
        self.image = png(self.colors)
        self.tokens = [("EV-RGB-" + bytes(self.colors).hex().upper()) if i == 0
                       else ("EV-" + secrets.token_hex(6).upper()) for i in range(count)]
        self.secrets = {r:secrets.token_hex(16) for r in ROUTES}
        self.active = 0
        self.peak = 0
        self.first_request = threading.Event()
        self.release_workers = threading.Event()
        self.release_workers.set()
        self.origin = time.monotonic()
        (root/"test-image.png").write_bytes(self.image)
        for i in range(1,count):
            (root/f"input-{i:02}.txt").write_text(self.tokens[i],encoding="utf-8")
    def start(self):
        for route in ROUTES:
            owner = self
            class Handler(BaseHTTPRequestHandler):
                def log_message(self, *args): pass
                def do_POST(self):
                    try:
                        length = int(self.headers.get("Content-Length","0"))
                        check(length <= 8000000,"Unexpected fixture request size")
                        body = json.loads(self.rfile.read(length))
                        label = self.server.label
                        check(self.path.endswith("/chat/completions"), "Unexpected provider path " + self.path)
                        check(body["model"] == ROUTES[label][1], "Unexpected wire model")
                        check(self.headers.get("Authorization")=="Bearer "+owner.secrets[label],"Wrong route credential")
                        text, calls = owner.reply(label,body)
                        self.emit(body,text,calls)
                    except Exception as e:
                        with owner.lock: owner.errors.append(str(e))
                        self.send_error(400,"Fixture failed")
                def emit(self, body, text, calls):
                    cid = "chatcmpl-" + secrets.token_hex(6)
                    common = {"id":cid, "created":int(time.time()),"model":body["model"]}
                    made = [{"index":i,"id":"call_"+secrets.token_hex(6),"type":"function",
                             "function":{"name":n,"arguments":json.dumps(a)}} for i,(n,a) in enumerate(calls)]
                    finish = "tool_calls" if calls else "stop"
                    delta = {"role":"assistant","content":text or None}
                    if made: delta["tool_calls"]=made
                    if body.get("stream"):
                        def event(d,reason):
                            return "data: "+json.dumps({**common,"object":"chat.completion.chunk",
                               "choices":[{"index":0,"delta":d,"finish_reason":reason}]})+"\n\n"
                        buf=(event(delta,None)+event({},finish)+"data: [DONE]\n\n").encode()
                        mime="text/event-stream"
                    else:
                        buf=json.dumps({**common,"object":"chat.completion","choices":[{"index":0,"message":delta,"finish_reason":finish}]}).encode()
                        mime="application/json"
                    self.send_response(200); self.send_header("Content-Type",mime)
                    self.send_header("Content-Length",str(len(buf))); self.end_headers(); self.wfile.write(buf)
            srv=LocalProviderServer(("127.0.0.1",0),Handler)
            srv.label=route
            self.servers.append(srv)
            threading.Thread(target=srv.serve_forever,daemon=True).start()
    def close(self):
        for srv in self.servers: srv.shutdown(); srv.server_close()
    def reply(self, route, body):
        msgs = body["messages"]
        advertised = {x["function"]["name"]:x["function"]["parameters"] for x in body.get("tools",[])}
        users = "\n".join(str(m.get("content","")) for m in msgs if m["role"] == "user")
        output = "\n".join(str(m.get("content","")) for m in msgs if m["role"] == "tool")
        imgs = image_bytes(msgs)
        matched = re.search(r"TEAM-JOB-(\d+)\b",users)
        if "TEAM-BRIDGE" in users: name = "bridge"
        elif "TEAM-REVIEW" in users: name = "review"
        elif matched: name = self.roles[int(matched[1])]
        elif "TEAM-ROOT" in users: name = "lead"
        else: name = "aux"
        # Some title requests contain a copy of the prompt but do not advertise team tools.
        if not advertised and name in ("lead","bridge"): name="aux"
        with self.lock:
            self.calls.append({"route":route,"role":name,"wire_model":body["model"],"images":len(imgs),
                "effort":body.get("reasoning_effort",body.get("reasoningEffort")),"t":round(time.monotonic()-self.origin,3)})
        if name=="aux": return "Synthetic integration exercise", []
        if name=="bridge":
            check(route=="A","Unexpected bridge provider")
            if not output:
                start=next((n for n in advertised if n.endswith("kilo_team_start")),None)
                check(start is not None,"Kilo MCP tool discovery failed: "+str(list(advertised)))
                return "",[tool(start,job_ref="offline-check",task="TEAM-ROOT. Dispatch synthetic jobs and collect evidence.")]
            sid=re.search(r"ses_[A-Za-z0-9_-]+",output)
            check(sid is not None,"MCP launch did not return a session: "+output[:350])
            return "BRIDGE-STARTED "+sid[0],[]
        check(route == ("A" if name=="lead" else ROLES[name]), "Unexpected provider for role "+name)
        if route=="A": check(not imgs,"Image reached text-only route")
        if name=="lead":
            done = {i for i,t in enumerate(self.tokens) if t in output}
            if len(done) < self.count:
                start = next(i for i in range(self.count) if i not in done)
                jobs = [i for i in range(start,min(start+ROUNDS,self.count)) if i not in done]
                return "",[tool("task",description=({0:"核对样例图和编号",1:"生成仪表板数据文件",2:"生成示例预览页面"}.get(i,f"核对第 {i:02} 号样例记录")),
                        prompt=f"TEAM-JOB-{i:02}. Inspect assigned local file.",subagent_type="teamagent-"+self.roles[i]) for i in jobs]
            if "AUDIT-OK" not in output:
                return "",[tool("task",description="复核页面、数据与队员回执",prompt="TEAM-REVIEW. Independently audit these receipts: "+" ".join(self.tokens),subagent_type="teamagent-review")]
            if not any(tc.get("function",{}).get("name")=="board_read" for m in msgs for tc in (m.get("tool_calls") or [])) and "board_read" in advertised:
                return "",[tool("board_read",limit=50)]
            return "TEAM-FINISHED AUDIT-OK "+" ".join(sorted(done_token for done_token in self.tokens if done_token in output)),[]
        earlier = [t["function"]["name"] for m in msgs for t in (m.get("tool_calls") or [])]
        if name=="review":
            check(all(t in users for t in self.tokens),"Reviewer missing child receipts")
            if "read" not in earlier: return "",[tool("read",filePath=str(self.root/"input-01.txt"))]
            check(self.tokens[1] in output,"Review did not inspect source")
            if earlier.count("read")==1 and self.count>=3:
                return "",[tool("read",filePath=str(self.root/"state.json")),tool("read",filePath=str(self.root/"index.html"))]
            if self.count>=3: check("fetch('./state.json')" in output and '"stage"' in output,"Missing frontend/backend evidence in review")
            return "AUDIT-OK " + str(self.count),[]
        i=int(matched[1])
        if "read" not in earlier:
            with self.lock: self.active+=1; self.peak=max(self.peak,self.active)
            try:
                self.first_request.set()
                check(self.release_workers.wait(timeout=40),"Timed out waiting for the test viewer")
                time.sleep(0.35)
            finally:
                with self.lock: self.active-=1
            target="test-image.png" if name=="vision" else f"input-{i:02}.txt"
            return "",[tool("read",filePath=str(self.root/target))]
        if name=="vision":
            check(self.image in imgs, "Missing original typed PNG on visual provider")
            raw=next(x for x in imgs if x==self.image)
            idx=raw.index(b"IDAT")
            data_size=struct.unpack(">I",raw[idx-4:idx])[0]
            pixels=zlib.decompress(raw[idx+4:idx+4+data_size])
            observed="EV-RGB-"+pixels[1:4].hex().upper()
        else:
            matches=receipt(output);check(len(matches)==1,"Unexpected text file receipt")
            observed=matches[0]
        if self.count>=3 and i in (1,2) and not any(x in earlier for x in ("apply_patch","write")):
            if i==1:
                target="state.json"
                content=json.dumps({"stage":"open","receipt":observed})
            else:
                target="index.html"
                content=("<!doctype html><html lang=en><meta charset=utf-8><title>Team example</title><h1>Contract check</h1>"
                         "<output id=stage></output><script>fetch('./state.json').then(r=>r.json()).then(v=>{"
                         "document.getElementById('stage').textContent=v.stage;});</script><!-- "+observed+" --></html>")
            if "write" in advertised: return "",[tool("write",filePath=str(self.root/target),content=content)]
            check("apply_patch" in advertised,"No file-writing tool available to implementation agent: "+str(sorted(advertised)))
            return "",[tool("apply_patch",patchText="*** Begin Patch\n*** Add File: "+target+"\n+"+content+"\n*** End Patch")]
        if i==0 and "board_post" in advertised and "board_post" not in earlier:
            schema=advertised["board_post"]["properties"]["type"]
            opts=schema.get("enum",[])
            for part in schema.get("anyOf",[]): opts+=part.get("enum",[part.get("const")])
            kind=next((x for x in ("finding","status","note","message") if x in opts),None) or next((x for x in opts if x),"finding")
            return "",[tool("board_post",to="ALL",type=kind,body="Visual receipt "+observed)]
        return observed,[]

