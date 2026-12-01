# Security model

Hard guarantees are enforced in code (`src/policy/*`, tool registration), not only in model prompts.

## Modes

| `SCREENCONNECT_MODE` | Tools |
|----------------------|--------|
| `read` (default) | health, list/search, get session, details, events, server info |
| `write` | + notes, messages, rename, custom properties (all support `dryRun: true`) |
| `destructive` | + commands, toolbox, create session — **also requires** `SCREENCONNECT_ENABLE_COMMANDS=true` |

Tools outside the active mode are **not registered** (hidden from `tools/list`) and are rejected again inside the handler gate.

## Write dry-run & destructive confirmations

- All four write tools (`add_session_note`, `send_message_to_session`, `update_session_name`, `update_custom_properties`) support `dryRun: true` to validate the allowlist and inspect the target/merged state without mutating ScreenConnect.
- `send_command_to_session`, `send_toolbox_item`, and `create_session` require `confirm: true` and set `destructiveHint: true` (mcpproxy maps them as destructive, not write).
- `send_command_to_session` and `send_toolbox_item` accept an optional `expectedName` guard that verifies a case-insensitive match against the target session's `name` or `machineName` before queuing anything (`PolicyError: target_mismatch`).

## Session & tenant scope allowlists

**Fail-closed for mutations (`v0.3.0+`):** `SCREENCONNECT_MODE=write` and `SCREENCONNECT_MODE=destructive` refuse to start unless at least one scope allowlist below is configured (or `SCREENCONNECT_ALLOW_UNSCOPED_MUTATIONS=true` is explicitly set). This prevents accidental cross-tenant changes across all customer sessions.

Four composable allowlists are supported (OR within a single selector; AND across different selectors):

1. **`SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES`** *(recommended on live ScreenConnect instances)*: comma-separated `<1..8>=<value>` rules matched case-insensitively against `CustomPropertyValues[0..7]` (slot `1` is typically the customer/company name) and pushed upstream as `CustomProperty1 = '...'`. Same slot = OR (`1=Contoso,1=Lab`), different slots = AND (`1=Contoso,4=Server`).
   - `update_custom_properties` rejects attempts to modify a constrained slot outside the allowlist (`PolicyError: scope_escape`).
   - `create_session` rejects sessions whose `customPropertyValues` do not satisfy the configured allowlist.
2. **`SCREENCONNECT_ALLOWED_SESSION_IDS`**: comma-separated ScreenConnect session GUIDs for pinning pilot/lab access to specific endpoints (also blocks `create_session`).
3. **`SCREENCONNECT_ALLOWED_NAME_PREFIXES`**: comma-separated case-insensitive prefixes matched against `Name` / `GuestMachineName` (e.g. `PITW-,LAB-`).
4. **`SCREENCONNECT_ALLOWED_GROUPS`**: full session-group paths (e.g. `All Machines/Contoso`) for instances whose API payloads include `SessionGroupPath` / `GroupName`. Short tokens like `Machines` or `IT` do not match mid-path segments. Note that many ScreenConnect builds omit group fields in RESTful API Manager payloads — use `SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES`, `SCREENCONNECT_ALLOWED_SESSION_IDS`, or `SCREENCONNECT_ALLOWED_NAME_PREFIXES` on those instances.

Every configured allowlist is applied **both** upstream in `GetSessionsByFilter` and again client-side on every session-scoped call.

## Command status clarity

Destructive tools require **both** `SCREENCONNECT_MODE=destructive` and `SCREENCONNECT_ENABLE_COMMANDS=true`. If `SCREENCONNECT_ENABLE_COMMANDS=true` is set while `SCREENCONNECT_MODE` is `read` or `write`, commands remain **disabled**; `get_server_info` explicitly reports `commandsActive: false`, a human-readable `commandsStatus`, and a warning in `warnings[]`, and the server prints a warning to stderr at startup.

## Upstream response size cap

`ScreenConnectClient` caps upstream responses at `SCREENCONNECT_MAX_RESPONSE_BYTES` (default 10 MiB, maximum 50 MiB), checking both `Content-Length` and streamed bytes so broad unfiltered queries cannot exhaust server memory.

## Audit log

Each tool invocation emits one JSON line on **stderr** after redaction:

```json
{"type":"audit","ts":"...","tool":"search_sessions","tier":"read","ok":true}
```

Command previews are redacted (password/token patterns) and truncated to 120 characters. Structured fields such as `sessionId` stay readable for operator traceability. Secrets and secret-named fields are never logged.

## Transport

- **stdio** (default): zero open ports; ideal for desktop MCP clients and local `mcpproxy` setups. Use `SCREENCONNECT_MODE=read` and `SCREENCONNECT_ENABLE_COMMANDS=false` until write/destructive is explicitly approved.
- **Streamable HTTP** (`MCP_TRANSPORT=http`): single-tenant MCP Streamable HTTP endpoint at `/mcp` plus unauthenticated `GET /health`.
  - Requires `MCP_HTTP_BEARER_TOKEN` of at least **32 characters** (validated via constant-time `timingSafeEqual`).
  - Defaults to loopback (`127.0.0.1:8080`). Validates `Host` headers (DNS rebinding protection) and `Origin` headers (defaults to localhost; customize via `MCP_HTTP_ALLOWED_ORIGINS`).
  - Caps incoming POST bodies at 1 MiB.
  - Terminate TLS in front of `/mcp` if exposing beyond loopback or a private container network; never expose without strong authentication.

## Base URL

`SCREENCONNECT_BASE_URL` must be `https://`. Plain `http://` is rejected, as are URLs containing embedded credentials, query strings, or fragments.
