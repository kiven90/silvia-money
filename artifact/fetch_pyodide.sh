#!/bin/bash
# Scarica Pyodide 0.29.3 e i pacchetti necessari in artifact/vendor/pyodide (vengono pubblicati come file dell'artifact).
set -e
cd "$(dirname "$0")"
V=vendor/pyodide; B=https://cdn.jsdelivr.net/pyodide/v0.29.3/full
mkdir -p $V
for f in pyodide.js pyodide.asm.js pyodide.asm.wasm python_stdlib.zip pyodide-lock.json; do curl -sf -o $V/$f $B/$f; done
python3 - "$V" <<'PY'
import json, sys
p = json.load(open(sys.argv[1] + "/pyodide-lock.json"))["packages"]; seen = set()
def add(n):
    n = n.lower().replace("_", "-")
    if n in seen or n not in p: return
    seen.add(n); [add(d) for d in p[n]["depends"]]
for w in ["fastapi", "sqlalchemy", "sqlite3", "tzdata"]: add(w)
open(sys.argv[1] + "/.files", "w").write("\n".join(p[n]["file_name"] for n in sorted(seen)))
PY
for f in $(cat $V/.files); do curl -sf -o $V/$f $B/$f; done
rm $V/.files
