# SQLBot MCP

MCP server wrapper for SQLBot agent APIs. It exposes SQLBot data-question, metadata, and alert operations as tools that Codex or other MCP clients can call.

## Tools

- `sqlbot_health`
- `sqlbot_list_datasources`
- `sqlbot_list_tables`
- `sqlbot_describe_table`
- `sqlbot_ask_data`
- `sqlbot_list_alert_rules`
- `sqlbot_run_alert_rule`
- `sqlbot_list_alert_events`

## Configuration

Required environment variables:

- `SQLBOT_URL`: SQLBot base URL, for example `http://183.196.108.32:18104`
- `SQLBOT_ACCESS_KEY`: SQLBot API access key
- `SQLBOT_SECRET_KEY`: SQLBot API secret key

Optional environment variables:

- `SQLBOT_PUBLIC_URL`: public URL used to expand relative image URLs
- `SQLBOT_TIMEOUT_MS`: request timeout, default `120000`
- `SQLBOT_LANG`: default language, default `zh-CN`

## Codex MCP Example

```toml
[mcp_servers.sqlbot]
command = "npx"
args = ["-y", "github:wenRou21/sqlbot-mcp"]
enabled = true
startup_timeout_sec = 180

[mcp_servers.sqlbot.env]
SQLBOT_URL = "http://183.196.108.32:18104"
SQLBOT_PUBLIC_URL = "http://183.196.108.32:18104"
SQLBOT_ACCESS_KEY = "<your SQLBot access key>"
SQLBOT_SECRET_KEY = "<your SQLBot secret key>"
SQLBOT_TIMEOUT_MS = "120000"
SQLBOT_LANG = "zh-CN"
```

For local development:

```bash
npm install
npm run build
node dist/index.js
```
