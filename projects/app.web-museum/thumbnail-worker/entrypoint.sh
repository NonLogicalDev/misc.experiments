#!/bin/sh
set -eu
mkdir -p /data/thumbnails
chown node:node /data/thumbnails
exec runuser -u node -- node /worker/worker.cjs
