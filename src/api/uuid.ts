/**
 * uuid の綴り。query や本文で受けた値が DB の uuid の列に渡るときに、schema の `pattern` で使う。
 *
 * `format: "uuid"` にしないのは、ajv-formats の uuid が `urn:uuid:` の頭を許すから —— Postgres の uuid は
 * それを読まず、受け付けた後で 500 になる。JSON schema の pattern には大文字小文字を無視する旗が無いので、
 * 両方を書く。
 */
export const UUID = "^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$";
