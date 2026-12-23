/** Tool schemas as compact TypeScript, for a script's `api()`: what the model reads to call a tool
 *  whose schema isn't in its prompt. */

type Json = Record<string, unknown>;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const MAX_DEPTH = 5;
const MAX_NOTE = 160;

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The name a tool has in a script: "mcp__my-server__do" is `tools.mcp__my_server__do`. */
export function scriptName(name: string): string {
  const id = name.replace(/[^\w$]/g, "_");
  return /^\d/.test(id) ? `_${id}` : id;
}

function note(description: unknown): string {
  if (typeof description !== "string") return "";
  const flat = description.replace(/\s+/g, " ").replace(/\*\//g, "* /").trim();
  return flat.length > MAX_NOTE ? `${flat.slice(0, MAX_NOTE - 1).trimEnd()}…` : flat;
}

function resolveRef(schema: Json, root: Json): Json {
  const ref = schema.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return schema;
  let at: unknown = root;
  for (const part of ref.slice(2).split("/")) at = isObject(at) ? at[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
  return isObject(at) ? at : {};
}

export function schemaToType(input: unknown, root: Json = isObject(input) ? input : {}, depth = 0): string {
  if (!isObject(input) || depth > MAX_DEPTH) return "unknown";
  const schema = resolveRef(input, root);
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(" | ") || "never";
  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union)) return [...new Set(union.map((s) => schemaToType(s, root, depth + 1)))].join(" | ");
  if (Array.isArray(schema.allOf)) return schema.allOf.map((s) => schemaToType(s, root, depth + 1)).join(" & ");
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return [...new Set(types.map((t) => oneType(t, schema, root, depth)))].join(" | ");
}

function oneType(type: unknown, schema: Json, root: Json, depth: number): string {
  switch (type) {
    case "string":
    case "boolean":
    case "null":
      return type;
    case "number":
    case "integer":
      return "number";
    case "array": {
      const item = schemaToType(schema.items, root, depth + 1);
      return /[ |&]/.test(item) && !item.startsWith("{") ? `(${item})[]` : `${item}[]`;
    }
    case "object":
    case undefined:
      break;
    default:
      return "unknown";
  }
  if (!isObject(schema.properties)) return type === "object" ? "Record<string, unknown>" : "unknown";
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields = Object.entries(schema.properties).map(([key, value]) => {
    const about = isObject(value) ? note(value.description) : "";
    return `${about ? `/** ${about} */ ` : ""}${IDENTIFIER.test(key) ? key : JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${schemaToType(value, root, depth + 1)}`;
  });
  return fields.length ? `{ ${fields.join("; ")} }` : "{}";
}

/** One tool as the script calls it, under its description. */
export function declareTool(name: string, description: string, schema: unknown, whole = true): string {
  const about = whole ? description.trim() : note(description);
  const args = schemaToType(schema);
  return `${about ? `${about.split("\n").map((l) => `// ${l}`.trimEnd()).join("\n")}\n` : ""}tools.${scriptName(name)}(${args === "{}" ? "" : `args: ${args}`})`;
}
