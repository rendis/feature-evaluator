# Feature Evaluator over MCP

The repository's [`.mcp.json`](../.mcp.json) starts [mcp-openapi-proxy](https://github.com/rendis/mcp-openapi-proxy) over stdio. It reads the local [OpenAPI 3 specification](../server/docs/openapi.yaml) at startup. Discovery works offline. Executing an operation sends a real HTTP request to the configured server.

## Start locally

1. Install the tested proxy version with Go 1.26.1 or newer and make the executable available on the MCP client's `PATH`.

   ```sh
   go install github.com/rendis/mcp-openapi-proxy/cmd/mcp-openapi-proxy@v0.0.0-20260429174508-dd166a0c6178
   command -v mcp-openapi-proxy
   ```

2. Start the [local backend](../README.md) and check `curl -fsS http://localhost:8080/features/healthz`. Adjust the port for your instance.
3. Launch the MCP server from the repository root. Clients that load project `.mcp.json` can use the checked-in entry. For clients starting elsewhere, use an absolute path for `MCP_SPEC` in your local config. Keep `/features` at the end of `MCP_BASE_URL`.

For Codex, use the equivalent entry in your local `config.toml`, replacing the example path.

```toml
[mcp_servers.feature-evaluator]
command = "mcp-openapi-proxy"

[mcp_servers.feature-evaluator.env]
MCP_SPEC = "/absolute/path/to/feature-evaluator/server/docs/openapi.yaml"
MCP_BASE_URL = "http://localhost:8080/features"
MCP_TOOL_PREFIX = "fe"
```

For Gemini CLI, merge the `feature-evaluator` entry from `.mcp.json` into `mcpServers` in your local settings. Use the same executable and environment in other stdio clients.

## Check the connection

With the configured `fe` prefix, MCP `tools/list` returns three tools. Try these arguments in order. The first two calls inspect the local specification. Only the third contacts the API.

| MCP tool | Arguments | Expected result |
|---|---|---|
| `fe_list_endpoints` | `{"method":"GET","path_prefix":"/healthz"}` | An item with `toolName` equal to `fe_get_healthz` |
| `fe_describe_endpoint` | `{"toolName":"fe_get_healthz"}` | `GET /healthz`, no authentication, and the configured `baseURLHint` |
| `fe_call_endpoint` | `{"toolName":"fe_get_healthz"}` | HTTP `status` 200 with `body.status` equal to `ok` |

The `toolName` in a result identifies an operation. Pass it as an argument to the describe and call tools. Use `q`, `tag`, `method` or `path_prefix` to narrow the list. For more results pass `nextCursor` back as `cursor`.

After [creating the example flag](../README.md#create-a-feature-and-a-rule) in `default`, try the [public evaluation example](../skills/feature-evaluator/SKILL.md#diagnose-an-evaluation). The enterprise user should receive `true`.

Reading the configuration requires a [bearer token or admin key](#authentication-and-workspaces) with `features.read`. Even with `AUTH_DISABLED=true` on the server, the proxy checks for credentials before sending the request. Discover `GET /admin/features/{key}`, inspect its parameters and pass these arguments to `fe_call_endpoint`.

```json
{
  "toolName": "fe_get_admin_features_key",
  "path": { "key": "checkout_v2" },
  "headers": { "X-Workspace": "default" }
}
```

Use `query` for query parameters and `body` for the request payload. The proxy also accepts `cookies`. Omit unused fields.

The proxy forwards only the `headers` declared for the operation. Copy their exact names from `fe_describe_endpoint`. To test a feature that declares `X-Region` in its [input contract](rule-engine.md#context-variables), add `"input": {"headers": {"X-Region": "CL"}}` inside the native evaluation body. This supplies rule inputs. Authentication still uses actual request credentials. For a fixed HTTP header, `MCP_EXTRA_HEADERS=X-Region:CL` applies to **every request** from that proxy.

## Authentication and workspaces

Check the target server and workspace before sending credentials. Use HTTPS for remote servers. Keep credentials in your client's private environment or token store, outside tracked configuration and tool arguments.

- `GET /healthz` and `GET /readyz` need no credentials. For other operations inspect `securityRequirements`. The proxy selects the first alternative it can satisfy. An anonymous alternative still leaves the feature's access policy in force.
- For a bearer token, supply `MCP_AUTH_BEARERAUTH_TOKEN` or the fallback `MCP_AUTH_TOKEN` to the proxy process. Provide the token without the `Bearer ` prefix.
- For operations that accept `ApiKeyAuth`, use `MCP_AUTH_APIKEYAUTH_KEY` with an API key scoped to the operation and workspace.
- Public evaluation and OFREP can run without credentials. Recording conversions at `POST /eval/conversions` requires `experiments.write` through a workspace member's bearer token or an admin API key.
- For OIDC, register a public client that allows the loopback callback `http://127.0.0.1:<port>/callback` with a dynamically allocated port. The console's callback URLs alone do not cover this login. The access token must include the API's configured [audience](configuration.md#oidc).
- Configure `MCP_OIDC_ISSUER` and `MCP_OIDC_CLIENT_ID` privately. Use a separate `MCP_AUTH_PROFILE` per environment. Run `mcp-openapi-proxy login feature-evaluator` from the project root or `mcp-openapi-proxy login --codex-server feature-evaluator` for the Codex entry. Use the same profile when running the server, `status` or `logout`.
- Set `X-Workspace` per request. Without this header the server defaults to `default`. For a single fixed workspace, the proxy also supports `MCP_EXTRA_HEADERS=X-Workspace:default`.

## Regenerating the specification

Run `make swagger` from the repository root with Go, Node.js and npm available. The first run downloads the pinned tools. It generates Swagger 2 for the server UI, converts it to OpenAPI 3, then validates the result with kin-openapi before replacing `server/docs/openapi.yaml`. Restart the proxy to reload it.

Keep handler annotations in sync with route permissions. [The OpenAPI conversion step](../scripts/openapi.mjs) adds HTTP bearer authentication, anonymous evaluation alternatives and request constraints enforced outside Go binding tags.

## Troubleshooting

- **No tools or stale endpoints.** Verify the executable, working directory and `MCP_SPEC`. Use the generated OpenAPI 3 file `server/docs/openapi.yaml`. The intermediate Swagger 2 file is incompatible with the proxy.
- **`status: 0`.** Read `proxy_error`. This indicates a proxy failure, such as missing credentials or an unreachable server. The proxy checks the declared security requirements even if the local backend has authentication disabled.
- **HTTP error.** Inspect `status` and `body`, including any request ID. A 404 on the health check usually means the base URL or port is wrong. An authorization failure warrants checking the selected workspace, authentication scheme and permissions.
