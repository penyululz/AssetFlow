#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../linux/prepare.sh"
node_modules/.bin/tsx scripts/package.ts
stage=dist/stage/app
[[ $(cat "$stage/EDITION") == Community && ! -e "$stage/console-dist" && ! -e "$stage/drizzle/extension" ]]
for f in runtime/node/node runtime/pgsql/bin/{postgres,initdb,pg_ctl,pg_dump,pg_restore}; do
  [[ -x "$stage/$f" ]]
done
install -m 0755 packaging/local/assetflow "$stage/assetflow"
version=$(cat "$stage/VERSION")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$ ]]
if [[ ${1:-} == --package ]]; then
  deb="$work/community"
  install -d "$deb/DEBIAN" "$deb/usr/lib/assetflow" "$deb/usr/bin"
  cp -a "$stage/." "$deb/usr/lib/assetflow/"
  ln -s ../lib/assetflow/assetflow "$deb/usr/bin/assetflow"
  cat > "$deb/DEBIAN/control" <<EOF
Package: assetflow-community
Version: ${version/-/\~}
Architecture: amd64
Maintainer: AssetFlow contributors
Depends: libc6 (>= 2.39), libstdc++6, libatomic1, libgcc-s1, zlib1g, ca-certificates, bash
Conflicts: assetflow-host
Description: Single-user offline AssetFlow desktop workspace
EOF
  dpkg-deb --root-owner-group --build "$deb" dist/
fi
