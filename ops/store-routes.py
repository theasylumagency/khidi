"""Register the same two authenticated endpoints for a second paired shop.
No wildcard, listener, gateway, authentication or firewall changes. Run via launch.sh.
"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

def require(test, label):
    if not test:
        raise SystemExit(label)

def duplicate(source, primary, target):
    require(primary != target and all(re.fullmatch(r"store-[a-f0-9]{20,40}", key) for key in (primary, target)), "STORE_KEYS")
    require("api.khidi.app" in source, "API_HOST")
    prefix = "/api/v1/storefront/"
    output = source
    added = 0
    for name in ("showcase", "catalog"):
        path = prefix + primary + "/" + name
        matches = list(re.finditer(r"(?m)^[ \t]*location[ \t]+=[ \t]+" + re.escape(path) + r"\s*\{", source))
        require(len(matches) == 1, "EXACT_LOCATION_" + name)
        start = matches[0].start()
        index = matches[0].end()
        depth = 1
        while index < len(source) and depth:
            char = source[index]
            if char == "#":
                index = source.index("\n", index)
                continue
            depth += (char == "{") - (char == "}")
            index += 1
        require(not depth, "UNBALANCED")
        block = source[start:index]
        require(block.count(primary) == block.count(path) in (1,2) and block.count("location ") == 1 and len(block)<8192, "UNEXPECTED_BLOCK")
        require("proxy_pass " in block and not re.search(r"(?im)^\s*return\s+404", block), "NO_PROXY")
        if block.count(path) == 2:
            require(re.search(r"proxy_pass\s+http://127\.0\.0\.1:3100" + re.escape(path) + ";",block), "UNEXPECTED_UPSTREAM")
        clone = block.replace(path, prefix + target + "/" + name)
        require(primary not in clone, "OLD_KEY")
        if prefix + target + "/" + name in source:
            require(source.count(clone) == 1, "EXISTING_MISMATCH")
        else:
            output = output.replace(block, block + "\n" + clone, 1)
            added += 1
    return output, added

def run():
    primary, target, folder = sys.argv[1:]
    backup = Path(folder) / "gateway.before"
    dump = subprocess.check_output(["nginx", "-T"], stderr=subprocess.DEVNULL).decode()
    files = re.findall(r"(?m)^# configuration file (/etc/nginx/[^\n:]+):$", dump)
    candidates = set()
    for name in files:
        loc = Path(name).resolve()
        if not loc.is_file() or not str(loc).startswith("/etc/nginx/"):
            continue
        if ("/api/v1/storefront/" + primary + "/showcase").encode() in loc.read_bytes():
            candidates.add(loc)
    require(len(candidates) == 1, "API_SITE_COUNT")
    path = candidates.pop()
    old = path.read_bytes()
    updated, added = duplicate(old.decode(), primary, target)
    if not added:
        print("STORE_ROUTES_EXIST")
        return
    with backup.open("xb") as f:
        os.fchmod(f.fileno(),0o600)
        f.write(old)
    stat = path.stat()
    def put(data):
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
            os.fchown(f.fileno(),stat.st_uid,stat.st_gid)
            os.fchmod(f.fileno(),stat.st_mode & 0o777)
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, path)
    def reload():
        subprocess.run(["nginx", "-t"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
        subprocess.run(["systemctl", "is-active", "--quiet", "nginx"], check=True)
    require(old == path.read_bytes(), "SITE_CHANGED")
    put(updated.encode())
    try:
        reload()
    except BaseException:
        put(old)
        reload()
        raise
    print("STORE_ROUTES_OK", added)

if __name__ == "__main__":
    run()
