import type { FastifyInstance } from "fastify";

/**
 * uuid の綴り。query や本文で受けた値が DB の uuid の列に渡るときに、schema の `pattern` で使う。
 *
 * `format: "uuid"` にしないのは、ajv-formats の uuid が `urn:uuid:` の頭を許すから —— Postgres の uuid は
 * それを読まず、受け付けた後で 500 になる。JSON schema の pattern には大文字小文字を無視する旗が無いので、
 * 両方を書く。
 */
export const UUID = "^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$";

interface ObjectSchema {
  properties?: Record<string, { pattern?: string }>;
}

/** `schema` の中で `UUID` の形で受ける欄の名 */
const uuidFieldsOf = (schema: unknown): string[] =>
  Object.entries((schema as ObjectSchema | undefined)?.properties ?? {})
    .filter(([, field]) => field.pattern === UUID)
    .map(([name]) => name);

/** `values` の `fields` のうち、文字の物を小文字にする（`values` をそのまま書き替える） */
const lowercase = (values: unknown, fields: readonly string[]): void => {
  if (values === null || typeof values !== "object") return;
  const record = values as Record<string, unknown>;
  for (const field of fields) {
    const value = record[field];
    if (typeof value === "string") record[field] = value.toLowerCase();
  }
};

/**
 * `UUID` の形で受ける欄（path・query・本文の一段目）を、検証の前に小文字にそろえる（CAPTURE-514）。
 *
 * Postgres は uuid を大文字でも読み、小文字で返す。ところが値はそのまま、OpenFGA の object の名
 * （`archive:<id>`。名は大文字小文字を分ける）や保管庫の鍵（`org/<org>/crawls/<id>/…`）にもなる。
 * 大文字で呼ぶと、閲覧権限のあるアーカイブを 404 で断り、合本を別の鍵に書いていた。route ごとに
 * そろえると足し忘れるので、route より先に 1 度だけ掛ける。
 *
 * 一段目でない欄（段の報告の `results[].taskId`）はそろえない。Postgres と、同じ要求の中の照らし合わせにしか
 * 使わないため。名や鍵に使う uuid の欄を深い所に足すなら、ここを広げる。
 */
export const registerLowercaseUuids = (app: FastifyInstance): void => {
  app.addHook("preValidation", (request, _reply, done) => {
    const schema = request.routeOptions.schema;
    if (schema !== undefined) {
      lowercase(request.params, uuidFieldsOf(schema.params));
      lowercase(request.query, uuidFieldsOf(schema.querystring));
      lowercase(request.body, uuidFieldsOf(schema.body));
    }
    done();
  });
};
