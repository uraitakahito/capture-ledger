// Smithy の省略可能な項目と JSON の null は異なる。応答で null を返す項目だけを拡張する。
import { readFileSync } from "node:fs";
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const { shapes } = read(process.argv[2]);
const spec = read(process.argv[3]);
for (const [id, shape] of Object.entries(shapes)) {
  if (!id.startsWith("dev.captureledger#")) continue;
  const name = id.split("#")[1];
  for (const [key, member] of Object.entries(shape.members ?? {})) {
    if (!member.traits?.["dev.captureledger#nullable"]) continue;
    const schema =
      spec.components.schemas[name] ??
      spec.components.schemas[name.replace(/Output$/, "ResponseContent")];
    if (!schema?.properties?.[key]) throw new Error(id + "$" + key);
    schema.properties[key] = { anyOf: [schema.properties[key], { type: "null" }] };
  }
}
console.log(JSON.stringify(spec));
