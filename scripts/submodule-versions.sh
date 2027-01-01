#!/usr/bin/env bash
#
# submodule のバージョンを、compose の build 引数として渡せる形で export する。
# **単独では走らせない —— source して使う。**
#
# ## なぜ要るのか
#
# `docker-compose.yml` は submodule から image を建てるが、build context には `.git`
# が無い。だから中の `generate-version.mjs` は git に訊けず、環境変数から読む。
# 渡さないと `GIT_TAG` が空になり、バージョンは `"unknown"` に落ちる。
#
# それは `GetServerStatus` に出るだけでは済まない。**archive に焼き込まれる** ——
# `datapackage.json` の `software` と `browserhive:capture.build`、WARC の `warcinfo`。
# しかも `datapackage.json` 全体のハッシュが署名の対象なので、**署名済みのバイト列の
# 中で確定する**。実際、この仕組みが無かった間に撮った WACZ は
# `software: browserhive/unknown` を名乗っていた (実物を開いて確認)。
#
# ## タグの上に無ければ落とす
#
# `--exact-match` を付けているのは、外れたときに `describe` が**到達可能なタグ**しか
# 見ないから。タグの上に無い commit に `describe` を当てると、その commit から辿れる
# 最も近いタグが返り、それは最新バージョンとは限らない。
# 2026-10 まで browserhive は develop で開発し、タグは main の merge commit に在ったので、
# develop の commit を指した submodule では何メジャーも古い値が返った (上流でそれを踏み、
# `generate-version.mjs` を書き直した)。
#
# capture-ledger は「submodule はタグに固定する」を既に規約にしている —— CI の site job が
# `browserhivePin()` 経由でそれに依存している。ここで守らせるのはその規約の延長。
#
# 一時的に外したいときは、変数を明示すれば計算ごと飛ぶ:
#
#   BROWSERHIVE_TAG=v8.12.0+wip BROWSERHIVE_REV="$(git -C .upstream/browserhive rev-parse --short HEAD)" pnpm run stack:up
#
# REV も一緒に渡す。TAG だけを渡すと REV は計算されず、compose の既定の `dev` になり、BrowserHive は
# どの commit かを名乗れない build として起動を拒む。
#
# 渡す字は、頭の `v` を落とすと SemVer 2.0.0 のバージョンの字になる物にする。BrowserHive は v35.8.0 から、その字でないバージョンの build の
# 起動を拒む (WACZ Profile の `#build` が `build.version` をその字に決めている)。リリースの後の build は
# `-` でなく `+` で書く —— `-` は SemVer では「そのリリースより前」と読まれる。

# バージョンを渡せるのはこの 4 つだけ。wacz-signer / tsa / chromium-server-docker の Dockerfile は
# バージョンの ARG を持たない (上流の compose も渡していない)。
_versions_for() {
  local prefix="$1" path="$2"
  local tag_var="${prefix}_TAG" rev_var="${prefix}_REV"

  # 明示された値は尊重する。逃げ道であり、上書きの意図を消さないため。
  if [ -n "${!tag_var:-}" ]; then
    export "${tag_var}"
    [ -n "${!rev_var:-}" ] && export "${rev_var}"
    echo "  ${path}: ${!tag_var} (明示された値)"
    return 0
  fi

  if [ ! -d "${path}/.git" ] && [ ! -f "${path}/.git" ]; then
    echo "エラー: ${path} が初期化されていません。" >&2
    echo "  git submodule update --init --recursive" >&2
    return 1
  fi

  local tag
  if ! tag="$(git -C "${path}" describe --tags --exact-match 2>/dev/null)"; then
    local drifted
    drifted="$(git -C "${path}" describe --tags 2>/dev/null || echo '(タグ無し)')"
    echo "エラー: ${path} がタグの上に在りません (${drifted})。" >&2
    echo "  タグに固定するか、${tag_var} を明示してください。" >&2
    echo "  タグから外れた状態の describe は、到達不能なタグを見落として" >&2
    echo "  何メジャーも古いバージョンを返すことがあります —— その値は archive に残ります。" >&2
    return 1
  fi

  # 先頭の `v` は落とさない。受け側の generate-version.mjs が落とす。
  export "${tag_var}=${tag}"
  export "${rev_var}=$(git -C "${path}" rev-parse --short HEAD)"
  echo "  ${path}: ${tag} (${!rev_var})"
}

export_submodule_versions() {
  echo "submodule のバージョン:"
  _versions_for BROWSERHIVE .upstream/browserhive || return 1
  _versions_for WEB_FIXTURES .upstream/web-fixtures || return 1
  _versions_for REPLAYWEB_PLAYER .upstream/replayweb-player || return 1
  _versions_for CAPTURE_PLAYER .upstream/capture-player || return 1
  echo
}
