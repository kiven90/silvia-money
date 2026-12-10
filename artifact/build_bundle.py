"""Crea pybundle.json: sorgenti Python (app + dipendenze pure-python mancanti in Pyodide)."""
import json, sys, zipfile
from pathlib import Path
root = Path(__file__).resolve().parents[1]
files = {}
for p in (root / "backend" / "silvia").rglob("*.py"):
    files["silvia/" + p.relative_to(root / "backend" / "silvia").as_posix()] = p.read_text()
for p in (root / "backend" / "alembic").rglob("*"):
    if p.is_file() and p.suffix in (".py", ".mako") and "__pycache__" not in p.parts:
        files["alembic_app/" + p.relative_to(root / "backend" / "alembic").as_posix()] = p.read_text()
files["alembic.ini"] = (root / "backend" / "alembic.ini").read_text()
for whl in sys.argv[2:]:
    with zipfile.ZipFile(whl) as z:
        for n in z.namelist():
            if n.endswith(".py") or n.endswith(".mako") or n.endswith("py.typed") or (".dist-info/" in n and n.endswith(("METADATA", "entry_points.txt", "RECORD"))):
                files[n] = z.read(n).decode("utf-8")
Path(sys.argv[1]).write_text(json.dumps(files))
print(len(files), "file", Path(sys.argv[1]).stat().st_size // 1024, "KB")
