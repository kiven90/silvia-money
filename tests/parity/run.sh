#!/bin/sh
# Confronto Python <-> TypeScript e test del motore TypeScript.
set -e
cd "$(dirname "$0")/../../frontend"
npx esbuild ../tests/parity/ts_runner.ts --bundle --platform=node --format=esm --outfile=/tmp/parity/ts_runner.mjs --log-level=warning
npx esbuild ../tests/parity/engine.test.ts --bundle --platform=node --format=esm --outfile=/tmp/parity/engine.test.mjs --log-level=warning
node --test /tmp/parity/engine.test.mjs
cd ../backend
python ../tests/parity/parity.py --weeks "${WEEKS:-52}"
python ../tests/parity/parity.py --weeks 40 --plain
