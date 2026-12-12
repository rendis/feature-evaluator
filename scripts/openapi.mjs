// Add OpenAPI 3 semantics that Swag's Swagger 2 annotations cannot express.
import { readFileSync } from "node:fs";

const spec = JSON.parse(readFileSync(0, "utf8"));
const { schemas, securitySchemes, parameters = {} } = spec.components;
securitySchemes.BearerAuth = { type: "http", scheme: "bearer", bearerFormat: "JWT" };

// Keep credentials ahead of the anonymous fallback. The proxy uses the first
// alternative it can satisfy. Conversions always require experiments.write.
const ofrep = ["/ofrep/v1/evaluate/flags", "/ofrep/v1/evaluate/flags/{key}"];
for (const path of ["/eval", "/eval/bulk", "/eval/active", ...ofrep]) {
  spec.paths[path].post.security.push({});
}

// Reuse the header in OAS 3 while keeping it visible in Swagger UI.
spec.components.parameters = parameters;
for (const item of Object.values(spec.paths)) {
  for (const op of Object.values(item)) {
    if (!op.parameters) continue;
    op.parameters = op.parameters.map((param) => {
      if (param.in !== "header" || param.name !== "X-Workspace") return param;
      parameters.Workspace = param;
      return { $ref: "#/components/parameters/Workspace" };
    });
  }
}

// An OFREP context is an open map with a single mandatory string key.
for (const name of ["dto.OFREPEvalRequest", "dto.OFREPBulkRequest"]) {
  const context = schemas[name].properties.context;
  context.required = ["targetingKey"];
  context.properties = { targetingKey: { type: "string", minLength: 1 } };
}

process.stdout.write(JSON.stringify(spec));
