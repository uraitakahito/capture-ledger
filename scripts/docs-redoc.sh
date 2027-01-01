#!/usr/bin/env bash
# docs の API リファレンス (docs-site/public/api-reference/。英語は /api-reference/、日本語は /ja/api-reference/) が
# OpenAPI (generated/openapi.json) を描くのに使う Redoc (https://github.com/Redocly/redoc。MIT) を、npm の tarball から取り、
# docs-site/public/api-reference/redoc/ に置く。置いた物は repo に入れ、手で直さない。
#   scripts/docs-redoc.sh          下のバージョンの tarball を取り、npm の integrity (sha512) を見て、redoc.standalone.js と許諾の文を置き直す
#   scripts/docs-redoc.sh --check  置いてある物が、下の sha256 と同じかを見る (site:check が走らせる。取りに行かない)
# npm の依存にしないのは、redoc の package が React などを丸ごと引き、docs の build に要るのは standalone の 1 本だけだから。
# バージョンは 2.x を使う。3.x は、読む人の browser から Redocly へ使われ方を送り (telemetry。既定で入)、図の印を cdn.redocly.com から取るため。
# 2.x の standalone は外へ取りに行かないが、左の欄の下の「API docs by Redocly」の印 (img) だけは cdn.redoc.ly を指す。
# これは、ページの Content-Security-Policy (docs-site/public/api-reference/index.html) が止める (読む人の browser から外へ出ない)。
# 上げる時は、バージョン・integrity (npm の registry の dist.integrity)・下の 3 つの sha256 を一緒に替え、scripts/docs-redoc.sh を流して commit する。
# 公開から 72 時間たっていないバージョンは使わない (pnpm-workspace.yaml の minimumReleaseAge と同じ)。
# pagetray (uraitakahito/pagetray の scripts/docs-redoc.sh) と同じバージョン・同じ形。
# 要る物: curl・tar・openssl・base64・shasum か sha256sum。
set -euo pipefail
finished=false
finish() {
  finished=true
  exit 0
}

REDOC_VERSION=2.5.4
REDOC_INTEGRITY=sha512-M6jWhG1qoBnH6TFmzJnstyCZ87HmOY/UzDm78mHiYihEdlV/YcS9ogOo1NlElnJMeLsyxHFe2yFc4sNjHTrABQ==
# 置く物: tarball の中の path と、置く名と、その sha256。
FILES="
package/bundles/redoc.standalone.js redoc.standalone.js dcaf76612bc4a3fbcc923a8966dee2f6146a5f32e5ce1b6f02dd60cbbf89500b
package/bundles/redoc.standalone.js.LICENSE.txt redoc.standalone.js.LICENSE.txt eed602ec32e00b2b9df1984fbcc26a687b1b3193ec01961389c4b8439e6edf73
package/LICENSE LICENSE d3026d549cf68ab7355bcfa85877bf8f845b3334a7efbfdc63936432fb34ff0e
"

root=$(cd "$(dirname "$0")/.." && pwd)
dest="$root/docs-site/public/api-reference/redoc"
ng() {
  echo "NG: $*" >&2
  exit 1
}
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

check_placed() {
  local from name want got extra
  while read -r from name want; do
    [ -n "$name" ] || continue
    [ -f "$dest/$name" ] || ng "docs-site/public/api-reference/redoc/$name が無い（scripts/docs-redoc.sh を流す）"
    got=$(sha256 "$dest/$name")
    [ "$got" = "$want" ] || ng "docs-site/public/api-reference/redoc/$name が Redoc $REDOC_VERSION の物と違う（${got}。$want のはず）。手で直さない"
  done <<<"$FILES"
  extra=$(cd "$dest" && ls | grep -vxF "$(echo "$FILES" | awk 'NF { print $2 }')" || true)
  [ -z "$extra" ] || ng "docs-site/public/api-reference/redoc/ に、置いた物のほかの file がある: $extra"
}

if [ "${1:-}" = "--check" ]; then
  check_placed
  echo "docs-site/public/api-reference/redoc/ は Redoc $REDOC_VERSION の物と同じ"
  finish
fi
[ -z "${1:-}" ] || { echo "使い方: scripts/docs-redoc.sh [--check]" >&2; exit 2; }

work=$(mktemp -d)
trap 'status=$?; rm -rf "$work"; if [ "$status" = 0 ] && ! $finished; then echo "NG: 途中で止まった（上の誤りを見る）" >&2; exit 1; fi' EXIT
curl -fsSL --retry 5 --retry-connrefused --retry-delay 5 --connect-timeout 20 -o "$work/redoc.tgz" \
  "https://registry.npmjs.org/redoc/-/redoc-$REDOC_VERSION.tgz"
got="sha512-$(openssl dgst -sha512 -binary "$work/redoc.tgz" | base64 | tr -d '\n')"
[ "$got" = "$REDOC_INTEGRITY" ] || ng "redoc-$REDOC_VERSION.tgz の integrity が違う（${got}。$REDOC_INTEGRITY のはず）"
mkdir -p "$work/x"
tar -xzf "$work/redoc.tgz" -C "$work/x"
rm -rf "$dest"
mkdir -p "$dest"
while read -r from name want; do
  [ -n "$name" ] || continue
  [ -f "$work/x/$from" ] || ng "redoc-$REDOC_VERSION.tgz に $from が無い"
  cp "$work/x/$from" "$dest/$name"
done <<<"$FILES"
check_placed
echo "置いた: docs-site/public/api-reference/redoc/（Redoc $REDOC_VERSION）"
finish
