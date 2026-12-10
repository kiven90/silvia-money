#!/bin/bash
# Costruisce la versione artifact in artifact/dist (index.html, assets, boot.js, pybundle.json).
# Le ruote pure-python (alembic, mako, python-multipart) vanno scaricate in artifact/wheels.
set -e
cd "$(dirname "$0")"
mkdir -p wheels
[ -n "$(ls wheels/*.whl 2>/dev/null)" ] || pip download --no-deps -d wheels alembic mako python-multipart -q
(cd ../frontend && npm run build:artifact)
mv dist/artifact.html dist/index.html
cp boot.js dist/boot.js
python3 build_bundle.py dist/pybundle.json wheels/*.whl
ls -la dist dist/assets
