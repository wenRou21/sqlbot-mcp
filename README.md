# SQLBot MCP

MCP server wrapper for SQLBot agent APIs. It exposes SQLBot data-question, metadata, and alert operations as tools that Codex or other MCP clients can call.

## Tools

- `sqlbot_health`
- `sqlbot_list_datasources`
- `sqlbot_list_tables`
- `sqlbot_describe_table`
- `sqlbot_ask_data`
- `sqlbot_generate_report`
- `sqlbot_list_alert_rules`
- `sqlbot_run_alert_rule`
- `sqlbot_list_alert_events`

## Configuration

Required environment variables:

- `SQLBOT_URL`: SQLBot base URL, for example `http://183.196.108.32:18104`
- `SQLBOT_ACCESS_KEY`: SQLBot API access key
- `SQLBOT_SECRET_KEY`: SQLBot API secret key

Optional environment variables:

- `SQLBOT_PUBLIC_URL`: public URL used to expand relative image URLs and rewrite SQLBot-local image URLs such as `127.0.0.1` or `localhost`. Defaults to `SQLBOT_URL`.
- `SQLBOT_TIMEOUT_MS`: request timeout, default `120000`
- `SQLBOT_LANG`: default language, default `zh-CN`
- `SQLBOT_REPORT_CHART_TIMEOUT_MS`: native chart generation timeout for `sqlbot_generate_report`, default `45000`
- `SQLBOT_REPORT_OUTPUT_DIR`: local SVG report output directory, default `outputs`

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

`image_url` fields returned by SQLBot are normalized before they are sent back to the MCP client. Relative image paths become absolute URLs, SQLBot-local image hosts are rewritten to `SQLBOT_PUBLIC_URL`, and locally generated fallback SVG reports return a `data:image/svg+xml;base64,...` image URL.

For local development:

```bash
npm install
npm run build
node dist/index.js
```
