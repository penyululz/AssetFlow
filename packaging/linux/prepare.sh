#!/usr/bin/env bash
# Run only in a disposable Linux build checkout. Supply the archives separately.
set -euo pipefail
cd "$(dirname "$0")/../.."
source packaging/linux/versions.env
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Use x86-64 Linux." >&2; exit 1; }
case ${1:-} in ""|--stage-only|--verify-inputs|--package) ;; *) exit 2 ;; esac
inputs=${AF_INPUTS:-"$PWD/packaging/inputs"}
node="node-v$NODE_VERSION-linux-x64.tar.xz"
pg="postgresql-$PG_VERSION.tar.bz2"
(cd "$inputs"; printf '%s  %s\n' "$NODE_SHA" "$node" "$PG_SHA" "$pg" | sha256sum -c -)
[[ ${1:-} != --verify-inputs ]] || exit 0
if compgen -G '.env*' >/dev/null; then echo "Use a clean checkout without .env files." >&2; exit 1; fi
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct)}
export NEXT_TELEMETRY_DISABLED=1
work=$(mktemp -d /tmp/assetflow-build.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
prefix=/usr/lib/assetflow/runtime/pgsql
export AF_BUILD_TOOLS="$work/tools"
mkdir -p "$AF_BUILD_TOOLS/node"
tar -xJf "$inputs/$node" -C "$AF_BUILD_TOOLS/node" --strip-components=1
tar -xjf "$inputs/$pg" -C "$work"
(
  cd "$work/postgresql-$PG_VERSION"
  # Programs find their libraries beside themselves, so the folder also works in Docker and when run from a stage.
  export LD_RUN_PATH='$ORIGIN/../lib'
  ./configure --prefix="$prefix" --disable-rpath --without-icu --without-readline
  make -j"${JOBS:-2}"
  make DESTDIR="$work" install
  make -C contrib/pg_trgm DESTDIR="$work" install
  cp COPYRIGHT "$work$prefix/server_license.txt"
)
mv "$work$prefix" "$AF_BUILD_TOOLS/pgsql"
"$AF_BUILD_TOOLS/pgsql/bin/initdb" --version && "$AF_BUILD_TOOLS/pgsql/bin/psql" --version
export PATH="$AF_BUILD_TOOLS/node/bin:$PATH"
# Node brings an older npm than the one the project pins. The reviewed one builds the package and is not shipped.
(cd "$work"; npm pack "npm@$NPM_VERSION" --silent >/dev/null)
[[ sha512-$(openssl dgst -sha512 -binary "$work/npm-$NPM_VERSION.tgz" | base64 -w0) == "$NPM_SRI" ]] || { echo "This npm is not the reviewed one." >&2; exit 1; }
npm install -g "$work/npm-$NPM_VERSION.tgz" --prefix "$AF_BUILD_TOOLS/node" --ignore-scripts --no-audit --no-fund
hash -r
npm ci --no-fund --no-audit
