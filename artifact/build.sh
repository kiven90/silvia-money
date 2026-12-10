#!/bin/bash
# Costruisce la versione artifact in artifact/dist (index.html + assets).
# Il backend gira nel browser: è il port TypeScript in frontend/src/local, verificato con tests/parity.
set -e
cd "$(dirname "$0")"
rm -rf dist
(cd ../frontend && npm run build:artifact)
mv dist/artifact.html dist/index.html
ls -la dist dist/assets
