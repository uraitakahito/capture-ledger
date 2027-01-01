---
title: 共有の IdP
description: 手元の Cognito の代役 Floci を、全ての製品で 1 つのプールに持つ共有の container idp.box の取り決めと、共通の DevOps の手。
---

手元で人を名乗らせる製品（capture-ledger・authzdesk・glossary-server）は、Cognito を真似る
[Floci](https://github.com/floci-io/floci) の、**1 つの共有のプール**を使います（CAPTURE-618）。Floci は共有の環境の
container `idp.box` で動き、プールをディスクに持つので、どの製品の dev を作り直しても、プール・client・人の `sub` は
替わりません。本番の IdP は Amazon Cognito で、このページは手元だけの話です。

立てる・止める・バージョンを上げる・プールや人を作るのは**共通の DevOps**（環境 `dev-idp`。持ち主は engineering、手続きは
「TPM に相談」）です。ほかのメンバーは `roster ask devops` で頼みます。

## 形

| 物               | 値                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| container        | `idp.box`（DNS の domain `box`。default の network のほかの container から `idp.box` で引ける）                                                          |
| image            | `docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c`（capture-ledger の CI の job `idp` と同じ digest） |
| 保存             | `FLOCI_STORAGE_MODE=persistent`。volume `idp-data-v1` を `/app/data` に付ける                                                                            |
| host から        | `http://127.0.0.1:8814`（中の 4566 に出す。LAN には出さない）                                                                                            |
| container から   | `http://idp.box:4566`                                                                                                                                    |
| トークンの `iss` | `http://127.0.0.1:8814/<プールの ID>`（`FLOCI_BASE_URL=http://127.0.0.1:8814`。Floci は要求の `Host` に依らず、この値から `iss` を作る）                 |
| プール           | `shared-dev`（1 つだけ）                                                                                                                                 |
| 秘密の置き場     | `~/.config/idp/`（folder は 700・file は 600）。人のパスワードと控え                                                                                     |

container の中の `127.0.0.1` は container 自身なので、container の中で動く製品（Windmill の flow・authzdesk など）は、
ブラウザ用の issuer（`http://127.0.0.1:8814/<プール>`。トークンの `iss` と字で照らす）と、自分が行く先
（`http://idp.box:4566/<プール>`）の 2 つを持ちます。`http://idp.box:4566` から取っても、`iss` は `127.0.0.1:8814` のままです。

### 作り直しても残る物

2027-01-01 に、使い捨ての container で、`stop` → `start`・`delete` → 同じ volume で `run`・書き込みの直後の `kill` → `start`
の 3 通りを試し、どれでも次が同じでした（CAPTURE-618 の段 0）:

- プールの ID・resource server と scope・群・app client の ID と secret・戻り先
- 利用者の `sub`・パスワード・群の出入り
- 署名の鍵（JWKS の `kid` と鍵）。前に出したトークンも、そのまま確かめられた

残らないのは、サインインの途中の状態（認可の code など）だけです。起こし直しの時にサインインの途中だった人は、やり直しになります。

## 取り決め

プールが 1 つなので、誰が何を作るかを決めてあります。Floci の管理の API は、届く物を誰でも通す（既定の鍵 `test`/`test`・
見出し無しも同じ）ので、これは API が守る決まりでなく、道具と人が守る取り決めです。

| 物                                                                                                            | 作る・直す                                                                            | 消す                                                        |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| プール `shared-dev`                                                                                           | 共通の DevOps（初めに 1 度）                                                          | しない                                                      |
| 人の利用者とそのパスワード                                                                                    | 共通の DevOps（足す頼みは Director から）                                             | しない（消すと `sub` が失われ、全ての製品の権限が宙に浮く） |
| 群（= 組織。`acme` ほか）と、利用者を群に入れる                                                               | 共通の DevOps                                                                         | しない                                                      |
| 試験の利用者（名は `<製品>-…`。web-capture は `capture-scheduler-e2e`・`capture-scheduler-exemptions-check`） | 作るのと群に入れるのは共通の DevOps。パスワードの置き直しは、その製品の試験がしてよい | しない                                                      |
| resource server（製品の名）と scope                                                                           | その製品の道具（capture-ledger は `pnpm run idp:bootstrap`）                          | しない                                                      |
| app client（名は `<製品>-<役>`。例 `capture-ledger-workbench`）                                               | その製品の道具。道具を持たない製品は共通の DevOps                                     | しない（使わなくなった client は残す）                      |
| プール（試験の物も）                                                                                          | 試験は共有の IdP にプールを作らない（作る試験は使い捨ての Floci で流す）              | —                                                           |

- どの道具も、access key `test` で呼ぶか、`Authorization` を付けずに呼びます（どちらも既定の account `000000000000` に落ちる）。数字 12 桁の鍵で呼ぶと、空の別の account に見えます。
- 人の利用者を 1 人に 1 つにすると、その人はどの製品でも同じ `sub` になり、authzdesk の `user:idp/<sub>` の権限が、ほかの製品から訊いても当たります。

## 共通の DevOps の手

guard の宣言に当たる命令は `roster infra run dev-idp -- <命令>` で打ちます。`-v` の左は字で書きます（変数や `$(…)` は guard が断る）。
パスワード・secret は画面・log・ページに出しません。

### 立てる（初めの 1 度）

宣言 `dev-idp` を組織の設定に取り込んだ後は、`--name idp.box` と `-v idp-data*` に当たる行を `roster infra run dev-idp --` を付けて打ちます。

```sh
container image pull docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c
container volume create idp-data-v1
mkdir -p -m 700 ~/.config/idp ~/.config/idp/backup
roster infra run dev-idp -- container run -d --name idp.box -p 127.0.0.1:8814:4566 -v idp-data-v1:/app/data \
  -e FLOCI_STORAGE_MODE=persistent -e FLOCI_BASE_URL=http://127.0.0.1:8814 \
  -m 512M -c 1 docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c
curl -s http://127.0.0.1:8814/_floci/init   # "ready":true を見る（この URL は ready の前でも 200 を返す）
```

> [!WARNING]
> `-p` には必ず `127.0.0.1:` を書く。`-p 8814:4566` と書くと LAN に開く。

- image の entrypoint は root で起き、`/app/data` を uid 1001 に `chown` してから 1001 で動きます。volume の file は 1001 の持ち物になります。
- 起きるまでは 1 秒ほど、memory は 512 MiB の上限の内で 340 MiB ほどでした（段 0 で測った）。

### プールを作る（初めの 1 度）

Cognito の JSON の API を、本文を標準入力で渡す関数 1 つで呼びます。作ったら読み戻して確かめます（2.4.0 は、書けなかった事を呼び手に返さない）。

```sh
cog() {  # cog <Action>。JSON の本文は標準入力から
  curl -sS --fail-with-body http://127.0.0.1:8814/ \
    -H "x-amz-target: AWSCognitoIdentityProviderService.$1" \
    -H 'content-type: application/x-amz-json-1.1' --data-binary @-
}
POOL=$(echo '{"PoolName":"shared-dev"}' | cog CreateUserPool | jq -r .UserPool.Id)
jq -n --arg p "$POOL" '{UserPoolId:$p,GroupName:"acme"}' | cog CreateGroup
```

人の利用者（`U` に利用者の名。その人の macOS の利用者の名と同じにする。capture-ledger の道具が `$(whoami)` で引くため）。パスワードの file は、終わりに改行を付けずに書きます（改行が混じると、ブラウザが覚えた字と合わない）。

```sh
U=<利用者>
umask 077
printf '%s' "Dev-$(openssl rand -base64 18 | tr -d '/+=\n')9a!" > "$HOME/.config/idp/$U.password"
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u,MessageAction:"SUPPRESS"}' | cog AdminCreateUser
jq -n --arg p "$POOL" --arg u "$U" --rawfile w "$HOME/.config/idp/$U.password" \
  '{UserPoolId:$p,Username:$u,Password:$w,Permanent:true}' | cog AdminSetUserPassword
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u,GroupName:"acme"}' | cog AdminAddUserToGroup
```

- ほかのプールから人を移す時は、前の `sub` を `AdminGetUser` で読み、`AdminCreateUser` の `UserAttributes` に `{"Name":"sub","Value":"<前の sub>"}` を渡すと、その `sub` で作れます（2.4.0 で確かめた）。前の権限の tuple が、そのまま当たります。
- パスワードを引き継ぐ時は、上の `printf` の中身を、前のパスワードを画面に出さずに読む形にします。

試験の利用者（パスワードは置かない。試験が毎回置く）:

```sh
for u in capture-scheduler-e2e capture-scheduler-exemptions-check; do
  jq -n --arg p "$POOL" --arg u "$u" '{UserPoolId:$p,Username:$u,MessageAction:"SUPPRESS"}' | cog AdminCreateUser
  jq -n --arg p "$POOL" --arg u "$u" '{UserPoolId:$p,Username:$u,GroupName:"acme"}' | cog AdminAddUserToGroup
done
```

道具を持たない製品の client（例: authzdesk。public・authorization code と PKCE）:

```sh
jq -n --arg p "$POOL" '{UserPoolId:$p,ClientName:"authzdesk-ui",
  AllowedOAuthFlows:["code"],AllowedOAuthScopes:["openid"],AllowedOAuthFlowsUserPoolClient:true,
  CallbackURLs:["http://127.0.0.1:8805/auth/callback"],ExplicitAuthFlows:["ALLOW_REFRESH_TOKEN_AUTH"]}' \
  | cog CreateUserPoolClient | jq -r .UserPoolClient.ClientId
```

確かめ:

```sh
echo '{"MaxResults":60}' | cog ListUserPools | jq '[.UserPools[].Name]'      # ["shared-dev"]
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u}' | cog AdminGetUser | jq '.UserAttributes[]|select(.Name=="sub")'
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u}' | cog AdminListGroupsForUser | jq '[.Groups[].GroupName]'
curl -s "http://127.0.0.1:8814/$POOL/.well-known/jwks.json" | jq '.keys[].kid'
```

### 止める・起こす

```sh
roster infra run dev-idp -- container stop idp.box
roster infra run dev-idp -- container start idp.box
```

PC を起こし直した後は、ほかの共有の環境と同じく `roster setup` が起こします。止めている間は、全ての製品の人のサインインと、
Windmill の flow のトークンの取り直しが止まります（出ているトークンは期限まで使える）。

### 控えを取る・戻す

```sh
roster infra run dev-idp -- container stop idp.box
roster infra run dev-idp -- container run --rm -v idp-data-v1:/d:ro -v /Users/<利用者>/.config/idp/backup:/b \
  docker.io/library/alpine:3.20 tar czf /b/idp-data-<日付>.tgz -C /d .
roster infra run dev-idp -- container start idp.box
```

- `-v` の左は字で書く決まりなので、`<利用者>` は打つ時に字で埋めます。置き場が無ければ `mkdir -p -m 700 ~/.config/idp/backup`。
- 取るのは、バージョンを上げる前・人や client を足す前。変わるのは足す時だけなので、毎日は要りません。
- **控えには署名の秘密の鍵（`cognito-pools.json`）とパスワードの hash が入ります。** `~/.config/idp/backup/`（700・file は 600）の外に置かない・上げない。
- 戻す: 止めて container を消し、新しい volume（`idp-data-v2`）に控えを展開して、その volume で「立てる」の `container run` を打ちます。

### バージョンを上げる

1. release notes で、保存の形・Cognito・`sub`・SecretHash の変更を読みます（2.8.0 は `sub` を書く要求を断り、secret の在る client の refresh に SecretHash を求めます）。
2. 控えを取り、控えを展開した使い捨ての volume に新しい digest の使い捨ての container を当てて、プール・client・`sub`・JWKS が読めるかを見ます。
3. 止めて消し、新しい digest で「立てる」の `container run`（同じ volume）。プールの ID・client の ID・人の `sub`・JWKS の `kid` が前と同じかを見ます。
4. 戻す時は、前の digest で同じ事をします（新しいバージョンが file の形を進めていたら、控えから戻す）。capture-ledger の CI の job `idp` の digest も揃えます。

### しない事

- プール・利用者・群・client を消す。`POST /_floci/state/reset` を呼ぶ（保存の形でも全てを消す）。volume を消す。
- `FLOCI_BASE_URL` を変える（全てのトークンの `iss` が替わる）。
- 127.0.0.1 のほかにポートを出す。

## 製品ごとの使い方

| 製品                 | client                                                                                              | 作る物                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| capture-ledger       | `capture-ledger-workbench`・`-deck`・`-cli`・`-windmill`・`-ai` と resource server `capture-ledger` | `pnpm run idp:bootstrap`（[開発環境](/capture-ledger/ja/development-environment/#開発用の-idpfloci)）                                                                 |
| capture-scheduler    | capture-ledger の `windmill` の client（引き渡し `.dev/idp.env` から写す）。e2e は試験の利用者 2 人 | 無し（e2e の既定は `E2E_IDP_URL=http://127.0.0.1:8814`・`E2E_IDP_POOL_NAME=shared-dev`）                                                                              |
| capture-deck（7090） | capture-ledger の `deck` の client（`dev:up` が渡す）                                               | 無し                                                                                                                                                                  |
| authzdesk（8805）    | `authzdesk-ui`（public・戻り先 `http://127.0.0.1:8805/auth/callback`）                              | 共通の DevOps（上の手）。authzdesk.box の env は、issuer `http://127.0.0.1:8814/<プール>`・backchannel `http://idp.box:4566/<プール>`・プールの ID・この client の ID |
| glossary-server      | `glossary-server-<役>`（作る時に決める）                                                            | 自分の道具が自分の client だけを足すか、共通の DevOps に頼む                                                                                                          |
