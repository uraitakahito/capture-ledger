---
title: The shared IdP
description: The shared container idp.box that keeps one pool of the local Cognito stand-in Floci for every product, the rules for using it, and the common DevOps steps.
---

The products that sign people in locally (capture-ledger, authzdesk, glossary-server) use **one shared pool** in
[Floci](https://github.com/floci-io/floci), a Cognito emulator (CAPTURE-618). Floci runs in the shared environment's
container `idp.box` and keeps its pool on disk, so recreating any product's dev setup leaves the pool, the clients and
people's `sub` values as they were. The production IdP (identity provider) is Amazon Cognito; this page is about the
local machine only.

**The common DevOps** runs it, upgrades it, and creates pools and people (environment `dev-idp`, owned by engineering,
procedure "ask the TPM"). Other members ask with `roster ask devops`.

## Shape

| Item            | Value                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container       | `idp.box` (DNS domain `box`; other containers on the default network find it as `idp.box`)                                                               |
| Image           | `docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c` (the same digest as capture-ledger's CI job `idp`) |
| Storage         | `FLOCI_STORAGE_MODE=persistent`, with the volume `idp-data-v1` at `/app/data`                                                                            |
| From the host   | `http://127.0.0.1:8814` (published to port 4566 inside; not on the LAN)                                                                                  |
| From containers | `http://idp.box:4566`                                                                                                                                    |
| Token `iss`     | `http://127.0.0.1:8814/<poolId>` (`FLOCI_BASE_URL=http://127.0.0.1:8814`; Floci builds `iss` from it whatever the request's `Host`)                      |
| Pool            | `shared-dev` (exactly one)                                                                                                                               |
| Secrets         | `~/.config/idp/` (folder 700, files 600): people's passwords and backups                                                                                 |

Inside a container, `127.0.0.1` is the container itself, so a product that runs in a container (the Windmill flow,
authzdesk) keeps two values: the issuer for browsers (`http://127.0.0.1:8814/<pool>`, compared character by
character with the token's `iss`) and where it goes itself (`http://idp.box:4566/<pool>`). Tokens fetched through
`http://idp.box:4566` still carry `iss` with `127.0.0.1:8814`.

### What survives recreating it

On 2027-01-01 a throwaway container was put through `stop` → `start`, `delete` → `run` on the same volume, and `kill`
right after a write → `start`. After each, these were the same (CAPTURE-618, step 0):

- The pool ID, the resource server and its scopes, the groups, the app clients' IDs and secrets, and the callbacks
- Users' `sub`, passwords and group membership
- The signing key (the JWKS `kid` and key). Tokens issued before still verified

Only sign-ins in progress (authorization codes and the like) are lost. Someone in the middle of signing in when it
restarts signs in again.

## Rules

There is one pool, so who creates what is decided. Floci's admin API lets through anything that reaches it (the
default key `test`/`test`, and no header at all), so these are rules the tools and people keep, not rules the API enforces.

| Item                                                                                                               | Creates and updates                                                                                    | Deletes                                                                                   |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| The pool `shared-dev`                                                                                              | The common DevOps (once)                                                                               | Never                                                                                     |
| People and their passwords                                                                                         | The common DevOps (the Director asks for new people)                                                   | Never (deleting loses the `sub`, and every product's permissions for it are left hanging) |
| Groups (= organizations; `acme` and others) and group membership                                                   | The common DevOps                                                                                      | Never                                                                                     |
| Test users (named `<product>-…`; web-capture has `capture-scheduler-e2e` and `capture-scheduler-exemptions-check`) | The common DevOps creates them and puts them in groups. The product's tests may set their passwords    | Never                                                                                     |
| Resource servers (named after the product) and scopes                                                              | The product's tool (capture-ledger: `pnpm run idp:bootstrap`)                                          | Never                                                                                     |
| App clients (named `<product>-<role>`, such as `capture-ledger-workbench`)                                         | The product's tool; the common DevOps for a product without one                                        | Never (leave unused clients in place)                                                     |
| Pools (test pools too)                                                                                             | Tests do not create pools on the shared IdP (a test that creates pools runs against a throwaway Floci) | —                                                                                         |

- Every tool calls with the access key `test` or with no `Authorization` header (both fall back to the default account `000000000000`). A 12-digit key points at a different, empty account.
- With one user per person, each person has the same `sub` in every product, and authzdesk's permissions on `user:idp/<sub>` hold when another product asks about them.

## The common DevOps steps

Commands the guard's declaration covers are run as `roster infra run dev-idp -- <command>`. Write the left side of
`-v` literally (the guard refuses variables and `$(…)`). Keep passwords and secrets off screens, logs and pages.

### Start it (once)

Once the `dev-idp` declaration is in the organization's settings, run the lines that match `--name idp.box` and `-v idp-data*` through `roster infra run dev-idp --`.

```sh
container image pull docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c
container volume create idp-data-v1
mkdir -p -m 700 ~/.config/idp ~/.config/idp/backup
roster infra run dev-idp -- container run -d --name idp.box -p 127.0.0.1:8814:4566 -v idp-data-v1:/app/data \
  -e FLOCI_STORAGE_MODE=persistent -e FLOCI_BASE_URL=http://127.0.0.1:8814 \
  -m 512M -c 1 docker.io/floci/floci:2.4.0@sha256:5ee85db604c4aa74ac76e07ea5cc83086f37bb472bf3dbb97e34019e48efae9c
curl -s http://127.0.0.1:8814/_floci/init   # look for "ready":true (this URL answers 200 even before it is ready)
```

> [!WARNING]
> Always write `127.0.0.1:` in `-p`. `-p 8814:4566` opens it to the LAN.

- The image's entrypoint starts as root, `chown`s `/app/data` to uid 1001 and runs as 1001. The volume's files belong to 1001.
- It was ready in about a second and used about 340 MiB within its 512 MiB limit (measured in step 0).

### Create the pool (once)

Call Cognito's JSON API through one function that takes the body on standard input. Read back what you created
(2.4.0 does not tell the caller when a write failed).

```sh
cog() {  # cog <Action>; JSON body on standard input
  curl -sS --fail-with-body http://127.0.0.1:8814/ \
    -H "x-amz-target: AWSCognitoIdentityProviderService.$1" \
    -H 'content-type: application/x-amz-json-1.1' --data-binary @-
}
POOL=$(echo '{"PoolName":"shared-dev"}' | cog CreateUserPool | jq -r .UserPool.Id)
jq -n --arg p "$POOL" '{UserPoolId:$p,GroupName:"acme"}' | cog CreateGroup
```

A person (`U` is the user name; make it the person's macOS user name, since capture-ledger's tools look it up with
`$(whoami)`). Write the password file without a trailing newline (a newline in it would not match what the browser saved).

```sh
U=<user>
umask 077
printf '%s' "Dev-$(openssl rand -base64 18 | tr -d '/+=\n')9a!" > "$HOME/.config/idp/$U.password"
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u,MessageAction:"SUPPRESS"}' | cog AdminCreateUser
jq -n --arg p "$POOL" --arg u "$U" --rawfile w "$HOME/.config/idp/$U.password" \
  '{UserPoolId:$p,Username:$u,Password:$w,Permanent:true}' | cog AdminSetUserPassword
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u,GroupName:"acme"}' | cog AdminAddUserToGroup
```

- To move a person from another pool, read their `sub` with `AdminGetUser` and pass `{"Name":"sub","Value":"<old sub>"}` in `AdminCreateUser`'s `UserAttributes`; the user is created with that `sub` (checked on 2.4.0), and permission tuples on it keep applying.
- To keep a password, replace what `printf` writes with a read of the old password that does not show it.

Test users (no password; the tests set one each run):

```sh
for u in capture-scheduler-e2e capture-scheduler-exemptions-check; do
  jq -n --arg p "$POOL" --arg u "$u" '{UserPoolId:$p,Username:$u,MessageAction:"SUPPRESS"}' | cog AdminCreateUser
  jq -n --arg p "$POOL" --arg u "$u" '{UserPoolId:$p,Username:$u,GroupName:"acme"}' | cog AdminAddUserToGroup
done
```

A client for a product without a tool (authzdesk, for example: public, authorization code with PKCE):

```sh
jq -n --arg p "$POOL" '{UserPoolId:$p,ClientName:"authzdesk-ui",
  AllowedOAuthFlows:["code"],AllowedOAuthScopes:["openid"],AllowedOAuthFlowsUserPoolClient:true,
  CallbackURLs:["http://127.0.0.1:8805/auth/callback"],ExplicitAuthFlows:["ALLOW_REFRESH_TOKEN_AUTH"]}' \
  | cog CreateUserPoolClient | jq -r .UserPoolClient.ClientId
```

Check:

```sh
echo '{"MaxResults":60}' | cog ListUserPools | jq '[.UserPools[].Name]'      # ["shared-dev"]
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u}' | cog AdminGetUser | jq '.UserAttributes[]|select(.Name=="sub")'
jq -n --arg p "$POOL" --arg u "$U" '{UserPoolId:$p,Username:$u}' | cog AdminListGroupsForUser | jq '[.Groups[].GroupName]'
curl -s "http://127.0.0.1:8814/$POOL/.well-known/jwks.json" | jq '.keys[].kid'
```

### Stop and start

```sh
roster infra run dev-idp -- container stop idp.box
roster infra run dev-idp -- container start idp.box
```

After the Mac restarts, `roster setup` starts it like the other shared environments. While it is stopped, people
cannot sign in to any product and the Windmill flow cannot get new tokens (tokens already issued work until they expire).

### Back up and restore

```sh
roster infra run dev-idp -- container stop idp.box
roster infra run dev-idp -- container run --rm -v idp-data-v1:/d:ro -v /Users/<user>/.config/idp/backup:/b \
  docker.io/library/alpine:3.20 tar czf /b/idp-data-<date>.tgz -C /d .
roster infra run dev-idp -- container start idp.box
```

- The left side of `-v` must be written literally, so fill in `<user>` when you type it. If the folder is missing, `mkdir -p -m 700 ~/.config/idp/backup`.
- Take one before an upgrade and before adding people or clients. It only changes when something is added, so daily backups are not needed.
- **A backup holds the signing private key (`cognito-pools.json`) and password hashes.** Keep it in `~/.config/idp/backup/` (700, files 600); never move or upload it.
- To restore, stop and delete the container, unpack the backup into a new volume (`idp-data-v2`), and run the `container run` from "Start it" on that volume.

### Upgrade

1. Read the release notes for changes to storage, Cognito, `sub` and SecretHash (2.8.0 refuses requests that write `sub` and asks for a SecretHash when refreshing with a client that has a secret).
2. Back up, unpack the backup into a throwaway volume, and point a throwaway container on the new digest at it to see that the pool, clients, `sub` values and JWKS read back.
3. Stop and delete, then run "Start it"'s `container run` with the new digest on the same volume. Check that the pool ID, client IDs, people's `sub` and the JWKS `kid` are unchanged.
4. To go back, do the same with the old digest (restore from the backup if the new version moved the file format on). Match the digest in capture-ledger's CI job `idp`.

### Never

- Delete the pool, users, groups or clients. Call `POST /_floci/state/reset` (it wipes everything, persistent or not). Delete the volume.
- Change `FLOCI_BASE_URL` (every token's `iss` would change).
- Publish the port anywhere but 127.0.0.1.

## How each product uses it

| Product             | Clients                                                                                                           | Who creates them                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| capture-ledger      | `capture-ledger-workbench`, `-deck`, `-cli`, `-windmill`, `-ai` and the resource server `capture-ledger`          | `pnpm run idp:bootstrap` ([Development environment](/capture-ledger/development-environment/#the-dev-idp-floci))                                                                    |
| capture-scheduler   | capture-ledger's `windmill` client (copied from the handoff file `.dev/idp.env`); its e2e uses the two test users | Nothing (the e2e defaults are `E2E_IDP_URL=http://127.0.0.1:8814` and `E2E_IDP_POOL_NAME=shared-dev`)                                                                               |
| capture-deck (7090) | capture-ledger's `deck` client (passed by `dev:up`)                                                               | Nothing                                                                                                                                                                             |
| authzdesk (8805)    | `authzdesk-ui` (public, callback `http://127.0.0.1:8805/auth/callback`)                                           | The common DevOps (the steps above). authzdesk.box's environment: issuer `http://127.0.0.1:8814/<pool>`, backchannel `http://idp.box:4566/<pool>`, the pool ID and this client's ID |
| glossary-server     | `glossary-server-<role>` (decided when it is built)                                                               | Its own tool adds only its own clients, or it asks the common DevOps                                                                                                                |
