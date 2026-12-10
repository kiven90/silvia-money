// Esegue richieste sul backend TypeScript (frontend/src/local) leggendo righe JSON da stdin.
import * as readline from "node:readline";
import { init, handle } from "../../frontend/src/local/server";
import { setToday } from "../../frontend/src/local/ctx";

init(null);
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  let out: unknown;
  if (m.op === "today") { setToday(m.value); out = { ok: true }; }
  else out = handle(m.method, m.path, m.query || "", m.body == null ? null : JSON.stringify(m.body)).res;
  process.stdout.write(JSON.stringify(out) + "\n");
});
