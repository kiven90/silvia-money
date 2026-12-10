#!/bin/bash
# usage: restart.sh DATADIR TODAY [fresh]
pkill -f "uvicorn silvia.main:app" ; sleep 1
[ "$3" = "fresh" ] && rm -rf $1
mkdir -p $1
cd $(cd "$(dirname "$0")/.." && pwd)/backend
SILVIA_DATA_DIR=$1 SILVIA_SETUP_CODE=prova-setup-123 SILVIA_TODAY=$2 SILVIA_STATIC_DIR=$(cd "$(dirname "$0")/.." && pwd)/frontend/dist nohup python -m uvicorn silvia.main:app --host 127.0.0.1 --port 8000 >> $1/server.log 2>&1 &
sleep 3
