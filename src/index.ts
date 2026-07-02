#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const DEFAULT_SQLBOT_URL = "http://127.0.0.1:18104";

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

type RequestOptions = {
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  timeoutMs?: number;
};

const config = {
  baseUrl: normalizeBaseUrl(process.env.SQLBOT_URL || DEFAULT_SQLBOT_URL),
  publicUrl: process.env.SQLBOT_PUBLIC_URL ? normalizeBaseUrl(process.env.SQLBOT_PUBLIC_URL) : undefined,
  accessKey: process.env.SQLBOT_ACCESS_KEY || "",
  secretKey: process.env.SQLBOT_SECRET_KEY || "",
  timeoutMs: Number.parseInt(process.env.SQLBOT_TIMEOUT_MS || "120000", 10),
  defaultLang: process.env.SQLBOT_LANG || "zh-CN"
};

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function requireAuth(): void {
  if (!config.accessKey || !config.secretKey) {
    throw new Error("Missing SQLBOT_ACCESS_KEY or SQLBOT_SECRET_KEY.");
  }
}

function withAuth(body: Record<string, unknown> = {}): Record<string, unknown> {
  requireAuth();
  return {
    access_key: config.accessKey,
    secret_key: config.secretKey,
    ...body
  };
}

async function requestSqlBot(path: string, options: RequestOptions = {}): Promise<JsonValue> {
  const method = options.method || "POST";
  const timeout = options.timeoutMs || config.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method,
      headers: method === "POST" ? { "content-type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(options.body || {}) : undefined,
      signal: controller.signal
    });
    const text = await response.text();
    const parsed = parseJson(text);
    if (!response.ok) {
      throw new Error(`SQLBot HTTP ${response.status}: ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`);
    }
    return normalizeImageUrls(parsed);
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text: string): JsonValue {
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

function normalizeImageUrls(value: JsonValue): JsonValue {
  if (!config.publicUrl) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeImageUrls(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }

  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && key.toLowerCase().includes("image") && item.startsWith("/")) {
      result[key] = `${config.publicUrl}${item}`;
    } else {
      result[key] = normalizeImageUrls(item);
    }
  }
  return result;
}

function asText(data: JsonValue) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

const server = new McpServer({
  name: "sqlbot-mcp",
  version: "0.1.0"
});

server.registerTool(
  "sqlbot_health",
  {
    title: "SQLBot Health",
    description: "Check whether the configured SQLBot server is reachable.",
    inputSchema: {}
  },
  async () => {
    const data = await requestSqlBot("/", { method: "GET", timeoutMs: 10000 });
    return asText({
      ok: true,
      base_url: config.baseUrl,
      response_type: typeof data
    });
  }
);

server.registerTool(
  "sqlbot_list_datasources",
  {
    title: "List SQLBot Datasources",
    description: "List SQLBot datasources available to the configured API key.",
    inputSchema: {
      oid: z.number().int().optional().describe("Optional workspace id for admin users.")
    }
  },
  async ({ oid }) => asText(await requestSqlBot("/api/v1/mcp/agent/list_datasources", { body: withAuth({ oid }) }))
);

server.registerTool(
  "sqlbot_list_tables",
  {
    title: "List SQLBot Tables",
    description: "List checked tables for a datasource.",
    inputSchema: {
      datasource_id: z.number().int().describe("SQLBot datasource id.")
    }
  },
  async ({ datasource_id }) =>
    asText(await requestSqlBot("/api/v1/mcp/agent/list_tables", { body: withAuth({ datasource_id }) }))
);

server.registerTool(
  "sqlbot_describe_table",
  {
    title: "Describe SQLBot Table",
    description: "Describe a SQLBot table and its checked fields.",
    inputSchema: {
      datasource_id: z.number().int().describe("SQLBot datasource id."),
      table_name: z.string().min(1).describe("Table name.")
    }
  },
  async ({ datasource_id, table_name }) =>
    asText(await requestSqlBot("/api/v1/mcp/agent/describe_table", { body: withAuth({ datasource_id, table_name }) }))
);

server.registerTool(
  "sqlbot_ask_data",
  {
    title: "Ask SQLBot Data Question",
    description: "Ask a natural-language data question and optionally return SQL, preview rows, analysis, and chart image URL.",
    inputSchema: {
      question: z.string().min(1).describe("Natural-language data question."),
      datasource_id: z.union([z.number().int(), z.string()]).optional().describe("Optional SQLBot datasource id."),
      finish_step: z
        .enum(["generate_sql", "query_data", "generate_chart"])
        .default("generate_chart")
        .describe("How far SQLBot should process the question."),
      return_img: z.boolean().default(true).describe("Generate chart image when possible."),
      include_analysis: z.boolean().default(true).describe("Include SQLBot analysis answer."),
      data_preview_limit: z.number().int().min(1).max(500).default(50).describe("Maximum preview rows to return."),
      lang: z.string().default(config.defaultLang).describe("zh-CN, zh-TW, en, or ko-KR.")
    }
  },
  async (args) =>
    asText(
      await requestSqlBot("/api/v1/mcp/agent/ask_data", {
        body: withAuth(args)
      })
    )
);

server.registerTool(
  "sqlbot_list_alert_rules",
  {
    title: "List SQLBot Alert Rules",
    description: "List SQLBot alert rules visible to the configured API key.",
    inputSchema: {
      datasource_id: z.number().int().optional().describe("Optional datasource id filter."),
      enabled: z.boolean().optional().describe("Optional enabled filter."),
      limit: z.number().int().min(1).max(500).default(100)
    }
  },
  async (args) =>
    asText(await requestSqlBot("/api/v1/mcp/agent/list_alert_rules", { body: withAuth(args) }))
);

server.registerTool(
  "sqlbot_run_alert_rule",
  {
    title: "Run SQLBot Alert Rule",
    description: "Run one SQLBot alert rule immediately.",
    inputSchema: {
      rule_id: z.number().int().describe("SQLBot alert rule id.")
    }
  },
  async ({ rule_id }) =>
    asText(await requestSqlBot("/api/v1/mcp/agent/run_alert_rule", { body: withAuth({ rule_id }) }))
);

server.registerTool(
  "sqlbot_list_alert_events",
  {
    title: "List SQLBot Alert Events",
    description: "List SQLBot alert events visible to the configured API key.",
    inputSchema: {
      rule_id: z.number().int().optional().describe("Optional alert rule id filter."),
      status: z.string().optional().describe("Optional SQLBot alert status filter."),
      limit: z.number().int().min(1).max(500).default(100)
    }
  },
  async (args) =>
    asText(await requestSqlBot("/api/v1/mcp/agent/list_alert_events", { body: withAuth(args) }))
);

const transport = new StdioServerTransport();
await server.connect(transport);
