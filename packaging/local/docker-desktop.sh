#!/usr/bin/env bash
# Native Linux only. The app and PostgreSQL both bind 127.0.0.1.
set -euo pipefail
[[ $(uname -s) == Linux && $EUID != 0 ]] || exit 1
umask 077
data="${XDG_DATA_HOME:-$HOME/.local/share}/assetflow-container"
mkdir -p "$data"
# initdb resolves the effective UID. Supply one synthetic entry, never the host account list.
endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
[[ -z ${DOCKER_CONTEXT:-} || -z ${DOCKER_HOST:-} ]] || { echo "Choose one local Docker context." >&2; exit 1; }
[[ $endpoint == unix:///* ]] || { echo "Use a local Linux Docker socket." >&2; exit 1; }
account=$(mktemp)
trap 'rm -f -- "$account"' EXIT
printf 'root:x:0:0:root:/root:/bin/bash\nassetflow:x:%s:%s:AssetFlow:/data:/bin/bash\n' "$(id -u)" "$(id -g)" > "$account"
docker run --rm --interactive --init --pull never --network host \
  --user "$(id -u):$(id -g)" --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m \
  --cap-drop ALL --security-opt=no-new-privileges:true \
  --mount "type=bind,src=$account,dst=/etc/passwd,readonly" \
  --mount "type=bind,src=$data,dst=/data" assetflow-community:3.4.0-beta.1
