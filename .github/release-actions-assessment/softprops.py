import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Thread
from urllib.parse import parse_qs, urlsplit

node, bundle = sys.argv[1:]
base = "http://127.0.0.1:18765"
repo = "/api/v3/repos/fixture/release"
tag = "v0.0.0-fixture"
token = "synthetic-fixture-token"
files = {
    f"kuchitoru-zero-community-{tag}.tar.gz": b"synthetic source archive\n",
    "image-digest.txt": b"synthetic digest\n",
    "sbom.spdx.json": b'{"name":"synthetic fixture"}\n',
    "cosign.bundle.json": b'{"fixture":true}\n',
}
files["SHA256SUMS"] = "".join(
    f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in files.items()
).encode()
for name, data in files.items():
    Path(name).write_bytes(data)

state = {"release": None, "assets": [], "events": []}
lock = Lock()


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, payload):
        data = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def route(self):
        if self.headers.get("Authorization", "").split()[-1:] != [token]:
            return self.reply(401, {"message": "synthetic token required"})
        path = urlsplit(self.path)
        data = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        with lock:
            if self.command == "GET":
                if path.path == f"{repo}/releases/tags/{tag}":
                    release = state["release"]
                    if release and not release["draft"]:
                        return self.reply(200, release)
                    return self.reply(404, {"message": "release not found"})
                if path.path == f"{repo}/releases":
                    return self.reply(200, [state["release"]] if state["release"] else [])
                if path.path == f"{repo}/releases/1/assets":
                    return self.reply(200, state["assets"])
            if self.command == "POST":
                if path.path == f"{repo}/releases/generate-notes":
                    assert json.loads(data)["tag_name"] == tag
                    state["events"].append("notes")
                    return self.reply(200, {"name": tag, "body": "synthetic notes"})
                if path.path == f"{repo}/releases":
                    value = json.loads(data)
                    assert value["tag_name"] == tag and value["draft"] is True
                    assert "synthetic notes" in value["body"]
                    assert value.get("make_latest") is None
                    state["events"].append("draft")
                    state["release"] = dict(
                        value, id=1, assets=state["assets"], prerelease=False,
                        target_commitish="fixture", html_url=f"{base}/fixture/releases/1",
                        upload_url=f"{base}/upload{{?name,label}}",
                    )
                    return self.reply(201, state["release"])
                if path.path == "/upload":
                    name = parse_qs(path.query)["name"][0]
                    assert state["release"]["draft"] and data == files[name]
                    assert all(asset["name"] != name for asset in state["assets"])
                    state["events"].append(name)
                    asset = dict(id=len(state["assets"]) + 1, name=name, label=None)
                    state["assets"].append(asset)
                    return self.reply(201, asset)
            if self.command == "PATCH" and path.path == f"{repo}/releases/1":
                value = json.loads(data)
                assert value["draft"] is False and value.get("make_latest") is None
                assert {asset["name"] for asset in state["assets"]} == files.keys()
                state["events"].append("finalize")
                state["release"].update(value)
                return self.reply(200, state["release"])
        return self.reply(404, {"message": "unexpected local fixture route"})

    do_GET = do_POST = do_PATCH = route


with ThreadingHTTPServer(("127.0.0.1", 18765), Handler) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    Path("output").touch()
    subprocess.run(
        [node, bundle],
        env={
            "PATH": os.defpath, "HOME": str(Path.cwd()),
            "INPUT_TOKEN": token, "GITHUB_API_URL": f"{base}/api/v3",
            "GITHUB_SERVER_URL": base, "GITHUB_REF": f"refs/tags/{tag}",
            "GITHUB_REPOSITORY": "fixture/release", "GITHUB_OUTPUT": str(Path("output").resolve()),
            "INPUT_GENERATE_RELEASE_NOTES": "true", "INPUT_FILES": "\n".join(files),
        },
        check=True,
        timeout=60,
    )
assert state["events"][:2] == ["notes", "draft"]
assert state["events"][-1] == "finalize"
assert set(state["events"][2:-1]) == files.keys()
print("Local release received notes, all five byte-identical assets, and finalization after uploads.")
