"""Esegue richieste sul backend Python (silvia.embedded) leggendo righe JSON da stdin."""
import asyncio
import json
import os
import sys
import tempfile

os.environ["SILVIA_DATA_DIR"] = tempfile.mkdtemp(prefix="parity-")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "backend"))
os.environ.setdefault("SILVIA_ALEMBIC_DIR", os.path.join(os.path.dirname(__file__), "..", "..", "backend", "alembic"))
from datetime import date  # noqa: E402

from silvia import clock, embedded  # noqa: E402

embedded.start("2027-01-04")
for line in sys.stdin:
    m = json.loads(line)
    if m["op"] == "today":
        clock.set_today(date.fromisoformat(m["value"]))
        out = {"ok": True}
    else:
        out = json.loads(asyncio.run(embedded.request(m["method"], m["path"], m.get("query") or "",
                                                      None if m.get("body") is None else json.dumps(m["body"]))))
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()
