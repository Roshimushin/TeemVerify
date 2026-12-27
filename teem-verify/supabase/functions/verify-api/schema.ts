// Claude's API compiles an answer's schema before it runs, and refuses one that compiles too large.
// "Text or null" fields are what make it large: each one multiplies the compiled size. So the schema
// is sent with those as plain text, empty when there is nothing to say, and the answer's empty text
// is turned back into null here. The rest of the code sees the shape prompts.ts describes.

// deno-lint-ignore no-explicit-any
type Schema = any;

const EMPTY = "Empty text when there is none, never null.";

function isTextOrNull(schema: Schema): boolean {
  return Array.isArray(schema?.type) && schema.type.length === 2 &&
    schema.type.includes("string") && schema.type.includes("null") && !schema.enum;
}

// The schema to send.
export function withoutNullText(schema: Schema): Schema {
  if (isTextOrNull(schema)) {
    return { ...schema, type: "string", description: schema.description ? `${schema.description}. ${EMPTY}` : EMPTY };
  }
  const out = { ...schema };
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, field]) => [name, withoutNullText(field)]),
    );
  }
  if (schema.items) out.items = withoutNullText(schema.items);
  return out;
}

// The answer, back in the original schema's shape.
export function restoreNulls(schema: Schema, value: Schema): Schema {
  if (isTextOrNull(schema)) {
    return typeof value === "string" && ["", "null"].includes(value.trim().toLowerCase()) ? null : value;
  }
  if (Array.isArray(value)) return schema.items ? value.map((v) => restoreNulls(schema.items, v)) : value;
  if (value && typeof value === "object" && schema.properties) {
    return Object.fromEntries(
      Object.entries(value).map(([name, v]) => [name, schema.properties[name] ? restoreNulls(schema.properties[name], v) : v]),
    );
  }
  return value;
}
