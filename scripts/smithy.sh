#!/usr/bin/env bash
# CLI の配布物と Maven の jar を照合してから、ロックした jar だけで生成する。
set -euo pipefail
cd "$(dirname "$0")/.."
version=1.74.1
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-aarch64 ;;
  Darwin-x86_64) platform=darwin-x86_64 ;;
  Linux-aarch64) platform=linux-aarch64 ;;
  Linux-x86_64) platform=linux-x86_64 ;;
  *) exit 2 ;;
esac
sha_for() {
  case "$1" in
    darwin-aarch64) echo ebb5e931936aa503055b4620c4981319f2b060656482553ada0151235ff0f1ac ;;
    darwin-x86_64) echo 06b5fa6660fd3ab0281511af1d04f3128e10fa6220c552bc2b94ff18d660886d ;;
    linux-aarch64) echo c563b5387c66fe04b8c459178dfcc08316798bc107c03fd92474dd8a0c028850 ;;
    linux-x86_64) echo 6b50c0b9f2443400bb7115b9badb54b3609816ec5fb4f625954eadd2f6b2f52a ;;
    *) return 1 ;;
  esac
}
cache="$PWD/.smithy-cli/$version-$platform"
mkdir -p "$cache"
if [[ ! -f "$cache/cli.zip" ]]; then
  curl --retry 3 -fsSL "https://github.com/smithy-lang/smithy/releases/download/$version/smithy-cli-$platform.zip" -o "$cache/cli.zip.part"
  mv "$cache/cli.zip.part" "$cache/cli.zip"
fi
echo "$(sha_for "$platform")  $cache/cli.zip" | shasum -a 256 -c -
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -qo "$cache/cli.zip" -d "$work"
cli="$work/smithy-cli-$platform"
case ${1:-build} in
  lock) "$cli/bin/smithy" lock; exit ;;
  format) "$cli/bin/smithy" format model; exit ;;
  build|check|diff) ;;
  *) exit 2 ;;
esac
"$cli/bin/smithy" format --check model
jq -e --slurpfile lock smithy-lock.json '
  [.maven.dependencies[]] - ($lock[0].artifacts|keys) == []
  and [.maven.repositories[].url] == $lock[0].repositories
' smithy-build.json >/dev/null || { echo 'pnpm run smithy:lock で依存を更新してください' >&2; exit 1; }
classpath="$cli/lib/*"
jq -r '.artifacts | to_entries[] | [.key,.value.sha1] | @tsv' smithy-lock.json > "$work/jars"
while IFS=$'\t' read -r coord digest; do
  [[ "$coord" =~ ^[a-zA-Z0-9._-]+:[a-zA-Z0-9._-]+:[0-9][a-zA-Z0-9._-]*$ ]]
  IFS=: read -r group artifact release <<< "$coord"
  path="${group//.//}/$artifact/$release/$artifact-$release.jar"
  jar="$cache/jars/$path"
  if [[ ! -f "$jar" ]]; then
    mkdir -p "$(dirname "$jar")"
    while read -r repo; do
      if curl --retry 2 -fsSL "$repo/$path" -o "$jar.part"; then
        mv "$jar.part" "$jar"
        break
      fi
    done < <(jq -r '.repositories[]' smithy-lock.json)
  fi
  echo "$digest  $jar" | shasum -a 1 -c - >/dev/null
  classpath="$classpath:$jar"
done < "$work/jars"
jq --arg root "$PWD" '.maven.dependencies=[] | .sources |= map($root + "/" + .)' smithy-build.json > "$work/config.json"
run() {
  SMITHY_DEPENDENCY_MODE=standard "$cli/bin/java" -classpath "$classpath" software.amazon.smithy.cli.SmithyCli "$@" -c "$work/config.json"
}
if [[ ${1:-} == diff ]]; then
  base=${SMITHY_DIFF_BASE:-$(git tag --sort=-version:refname -l 'v*' | sed -n '1p')}
  [[ -n "$base" ]] || { echo 'リリースタグを取得してください' >&2; exit 1; }
  git rev-parse --verify "$base^{commit}" >/dev/null
  if ! git cat-file -e "$base:model/main.smithy" 2>/dev/null; then
    echo "$base にはまだモデルがありません"
    exit
  fi
  git archive "$base" model | tar -x -C "$work"
  run diff --mode project --old "$work/model" --severity DANGER
  exit
fi
run build --output "$work/build"
spec=generated/openapi.json
node scripts/render-openapi.mjs "$work"/build/source/model/model.json "$work"/build/source/openapi/*.json | jq -S . > "$work/api.json"
if [[ ${1:-} == check ]]; then
  diff -u "$spec" "$work/api.json"
else
  mkdir -p generated
  cp "$work/api.json" "$spec"
fi
