#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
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

type JsonObject = { [key: string]: JsonValue };
type TableRow = Record<string, unknown>;

const config = {
  baseUrl: normalizeBaseUrl(process.env.SQLBOT_URL || DEFAULT_SQLBOT_URL),
  publicUrl: normalizeBaseUrl(process.env.SQLBOT_PUBLIC_URL || process.env.SQLBOT_URL || DEFAULT_SQLBOT_URL),
  accessKey: process.env.SQLBOT_ACCESS_KEY || "",
  secretKey: process.env.SQLBOT_SECRET_KEY || "",
  timeoutMs: Number.parseInt(process.env.SQLBOT_TIMEOUT_MS || "120000", 10),
  defaultLang: process.env.SQLBOT_LANG || "zh-CN",
  reportChartTimeoutMs: Number.parseInt(process.env.SQLBOT_REPORT_CHART_TIMEOUT_MS || "45000", 10),
  reportOutputDir: process.env.SQLBOT_REPORT_OUTPUT_DIR || "outputs"
};

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function isImageUrlKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-\s]/g, "_");
  return (
    normalized.includes("image") ||
    normalized.includes("img") ||
    normalized === "chart_url"
  );
}

function hasImageLikePath(value: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg)(?:[?#].*)?$/i.test(value) || value.includes("/image") || value.includes("/img");
}

function shouldRewriteAbsoluteImageUrl(url: URL): boolean {
  const base = new URL(config.baseUrl);
  return (
    url.origin === base.origin ||
    ["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(url.hostname)
  );
}

function resolveImageUrl(value: string, key: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return value;
  }
  const canRewrite = isImageUrlKey(key) || hasImageLikePath(trimmed);

  if (trimmed.startsWith("//")) {
    const protocolRelativeUrl = new URL(`${new URL(config.publicUrl).protocol}${trimmed}`);
    if (canRewrite && shouldRewriteAbsoluteImageUrl(protocolRelativeUrl)) {
      return `${config.publicUrl}${protocolRelativeUrl.pathname}${protocolRelativeUrl.search}${protocolRelativeUrl.hash}`;
    }
    return protocolRelativeUrl.toString();
  }

  if (trimmed.startsWith("/")) {
    return `${config.publicUrl}${trimmed}`;
  }

  try {
    const url = new URL(trimmed);
    if (canRewrite && shouldRewriteAbsoluteImageUrl(url)) {
      return `${config.publicUrl}${url.pathname}${url.search}${url.hash}`;
    }
    return value;
  } catch {
    if (canRewrite) {
      return new URL(trimmed, `${config.publicUrl}/`).toString();
    }
    return value;
  }
}

function shouldNormalizeImageUrl(key: string, value: string): boolean {
  return isImageUrlKey(key) || (key.toLowerCase() === "url" && hasImageLikePath(value));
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
  if (Array.isArray(value)) {
    return value.map((item) => normalizeImageUrls(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }

  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && shouldNormalizeImageUrl(key, item)) {
      result[key] = resolveImageUrl(item, key);
    } else {
      result[key] = normalizeImageUrls(item);
    }
  }
  return result;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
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

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function getPath(value: JsonValue | undefined, keys: string[]): unknown {
  let current: unknown = value;
  for (const key of keys) {
    const record = toRecord(current);
    if (!record) {
      return undefined;
    }
    current = record[key];
  }
  return current;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.replace(/,/g, "").trim();
    if (!normalized) {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function formatNumber(value: unknown, digits = 1): string {
  const number = toNumber(value) || 0;
  return new Intl.NumberFormat("zh-CN", {
    maximumFractionDigits: digits,
    minimumFractionDigits: number % 1 === 0 ? 0 : Math.min(1, digits)
  }).format(number);
}

function escapeXml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function rowsFromCandidate(candidate: unknown): { fields: string[]; rows: TableRow[] } | undefined {
  const record = toRecord(candidate);
  if (!record) {
    return undefined;
  }
  const data = record.data;
  if (!Array.isArray(data)) {
    return undefined;
  }
  const rows = data.filter((row): row is TableRow => Boolean(toRecord(row)));
  const fields = Array.isArray(record.fields)
    ? record.fields.filter((field): field is string => typeof field === "string")
    : Object.keys(rows[0] || {});
  return { fields, rows };
}

function getTabularData(result: JsonValue): { fields: string[]; rows: TableRow[] } {
  const candidates = [
    getPath(result, ["data", "data_preview"]),
    getPath(result, ["data", "raw", "data"]),
    getPath(result, ["data", "raw", "raw", "data"]),
    getPath(result, ["data", "data"])
  ];
  for (const candidate of candidates) {
    const table = rowsFromCandidate(candidate);
    if (table) {
      return table;
    }
  }
  return { fields: [], rows: [] };
}

function chooseReportFields(fields: string[], rows: TableRow[]) {
  const normalizedFields = fields.length ? fields : Object.keys(rows[0] || {});
  const labelPatterns = [/product/i, /game/i, /name/i, /产品/, /游戏/];
  const valuePatterns = [/gross/i, /revenue/i, /amount/i, /pay/i, /收入/, /充值/, /内购/, /金额/, /消耗/];
  const secondaryPatterns = [/net/i, /分后/, /利润/, /成本/];
  const stringFields = normalizedFields.filter((field) =>
    rows.some((row) => typeof row[field] === "string" && String(row[field]).trim())
  );
  const numericFields = normalizedFields.filter((field) => rows.some((row) => toNumber(row[field]) !== null));
  const labelField =
    stringFields.find((field) => labelPatterns.some((pattern) => pattern.test(field))) ||
    stringFields[0] ||
    normalizedFields[0] ||
    "";
  const valueField =
    numericFields.find((field) => valuePatterns.some((pattern) => pattern.test(field))) || numericFields[0] || "";
  const secondaryField =
    numericFields.find((field) => field !== valueField && secondaryPatterns.some((pattern) => pattern.test(field))) ||
    numericFields.find((field) => field !== valueField) ||
    "";
  return { labelField, valueField, secondaryField };
}

function makeReportSvg(title: string, rows: TableRow[], labelField: string, valueField: string, secondaryField: string) {
  const values = rows.map((row) => toNumber(row[valueField]) || 0);
  const max = Math.max(...values, 1);
  const total = values.reduce((sum, value) => sum + value, 0);
  const width = 1180;
  const height = Math.max(420, 150 + rows.length * 56);
  const left = 190;
  const top = 98;
  const barMax = 720;
  const barHeight = 32;
  const gap = 24;
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="40" y="48" font-family="Microsoft YaHei, SimHei, Arial, sans-serif" font-size="25" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>`,
    `<text x="40" y="76" font-family="Microsoft YaHei, SimHei, Arial, sans-serif" font-size="14" fill="#64748b">自动报告图表 · 主指标：${escapeXml(valueField)}${secondaryField ? ` · 参考指标：${escapeXml(secondaryField)}` : ""}</text>`
  ];

  rows.forEach((row, index) => {
    const value = values[index] || 0;
    const y = top + index * (barHeight + gap);
    const barWidth = Math.round((value / max) * barMax * 10) / 10;
    const share = total > 0 ? (value / total) * 100 : 0;
    const color = index === 0 ? "#2563eb" : index < 4 ? "#60a5fa" : value > 0 ? "#cbd5e1" : "#e2e8f0";
    const label = row[labelField] || `第${index + 1}项`;
    const secondary = secondaryField ? ` · ${secondaryField} ${formatNumber(row[secondaryField])}` : "";
    lines.push(`<text x="40" y="${y + 22}" font-family="Microsoft YaHei, SimHei, Arial, sans-serif" font-size="15" fill="#334155">${index + 1}. ${escapeXml(label)}</text>`);
    lines.push(`<rect x="${left}" y="${y}" width="${barMax}" height="${barHeight}" rx="6" fill="#f1f5f9"/>`);
    lines.push(`<rect x="${left}" y="${y}" width="${barWidth}" height="${barHeight}" rx="6" fill="${color}"/>`);
    lines.push(`<text x="${left + barMax + 18}" y="${y + 20}" font-family="Microsoft YaHei, SimHei, Arial, sans-serif" font-size="14" fill="#0f172a">${formatNumber(value)} · ${share.toFixed(1)}%${escapeXml(secondary)}</text>`);
  });

  const top1Share = total > 0 ? ((values[0] || 0) / total) * 100 : 0;
  const top4Share = total > 0 ? values.slice(0, 4).reduce((sum, value) => sum + value, 0) / total * 100 : 0;
  lines.push(`<rect x="40" y="${height - 52}" width="${width - 80}" height="1" fill="#e2e8f0"/>`);
  lines.push(`<text x="40" y="${height - 24}" font-family="Microsoft YaHei, SimHei, Arial, sans-serif" font-size="14" fill="#334155">合计 ${formatNumber(total)}；Top1 占比 ${top1Share.toFixed(1)}%；Top4 占比 ${top4Share.toFixed(1)}%。</text>`);
  lines.push("</svg>");
  return lines.join("\n");
}

function writeReportSvg(svg: string): string {
  const outputDir = path.isAbsolute(config.reportOutputDir)
    ? config.reportOutputDir
    : path.join(process.cwd(), config.reportOutputDir);
  mkdirSync(outputDir, { recursive: true });
  const filePath = path.join(outputDir, `sqlbot-report-${new Date().toISOString().replace(/[:.]/g, "-")}.svg`);
  writeFileSync(filePath, svg, "utf8");
  return filePath;
}

function buildFallbackReport(result: JsonValue, args: { data_preview_limit?: number }, warnings: string[]): JsonObject {
  const { rows } = getTabularData(result);
  if (!rows.length) {
    return {
      ok: isJsonObject(result) ? result.ok !== false : true,
      data: {
        mode: "query_data",
        report: {
          title: "SQLBot 数据报告",
          analysis: "查询成功，但结果为空或不是表格数据，无法生成有效图表。",
          conclusion: "当前口径下暂无可展示数据。",
          image_url: "",
          chart_path: "",
          chart_svg: "",
          row_count: 0
        },
        ask_result: isJsonObject(result) && result.data !== undefined ? result.data : result
      },
      warnings
    };
  }

  const fields = Object.keys(rows[0] || {});
  const { labelField, valueField, secondaryField } = chooseReportFields(fields, rows);
  if (!valueField) {
    return {
      ok: true,
      data: {
        mode: "query_data",
        report: {
          title: "SQLBot 数据报告",
          analysis: "查询结果没有可识别的数值指标，已返回原始数据但未生成图表。",
          conclusion: "需要在问题里明确一个数值指标，例如收入、消耗、金额或数量。",
          image_url: "",
          chart_path: "",
          chart_svg: "",
          row_count: rows.length
        },
        ask_result: isJsonObject(result) ? result.data ?? result : result
      },
      warnings
    };
  }

  const rankedRows = rows
    .slice()
    .sort((a, b) => (toNumber(b[valueField]) || 0) - (toNumber(a[valueField]) || 0))
    .slice(0, Math.min(rows.length, args.data_preview_limit || 10));
  const values = rankedRows.map((row) => toNumber(row[valueField]) || 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  const top1 = rankedRows[0];
  const top1Value = values[0] || 0;
  const top1Share = total > 0 ? top1Value / total * 100 : 0;
  const top4Share = total > 0 ? values.slice(0, 4).reduce((sum, value) => sum + value, 0) / total * 100 : 0;
  const positiveCount = values.filter((value) => value > 0).length;
  const zeroCount = values.filter((value) => value === 0).length;
  const title = "SQLBot 自动分析报告";
  const chartSvg = makeReportSvg(title, rankedRows, labelField, valueField, secondaryField);
  const chartPath = writeReportSvg(chartSvg);
  const imageUrl = svgToDataUrl(chartSvg);
  const topLabel = top1 ? top1[labelField] || "第一名" : "第一名";
  const analysis = [
    `本次结果共 ${rankedRows.length} 行，主指标为 ${valueField}，合计 ${formatNumber(total)}。`,
    `头部项目 ${topLabel} 为 ${formatNumber(top1Value)}，占比 ${top1Share.toFixed(1)}%，${top1Share >= 50 ? "头部集中度很高" : "头部集中度相对分散"}。`,
    `前 4 名合计占比 ${top4Share.toFixed(1)}%，${top4Share >= 80 ? "主要贡献集中在前几名" : "中腰部仍有一定贡献"}。`,
    zeroCount ? `结果中有 ${zeroCount} 个项目主指标为 0，需要区分是正常无量、未投放，还是数据回传/口径问题。` : `结果中有 ${positiveCount} 个项目主指标为正。`
  ].join("\n");
  const conclusion =
    top1Share >= 70
      ? `结论：当前盘面由 ${topLabel} 明显主导，建议优先复盘该项目的活动、投放、版本和付费点变化，同时关注尾部 0 值项目是否存在数据或经营异常。`
      : "结论：当前盘面没有单一项目绝对主导，建议继续拆分渠道、素材或合作方维度定位增长来源。";

  return {
    ok: true,
    data: {
      mode: "fallback_report",
      report: {
        title,
        analysis,
        conclusion,
        image_url: imageUrl,
        chart_path: chartPath,
        chart_svg: chartSvg,
        label_field: labelField,
        value_field: valueField,
        secondary_field: secondaryField,
        total,
        top1_share: top1Share / 100,
        top4_share: top4Share / 100,
        positive_count: positiveCount,
        zero_count: zeroCount,
        row_count: rankedRows.length
      },
      ask_result: isJsonObject(result) ? result.data ?? result : result
    },
    warnings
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
  "sqlbot_generate_report",
  {
    title: "Generate SQLBot Report",
    description:
      "Generate a SQLBot data report with analysis, conclusion, and chart. Falls back to a local SVG chart/report when SQLBot chart generation fails or times out.",
    inputSchema: {
      question: z.string().min(1).describe("Natural-language report request."),
      datasource_id: z.union([z.number().int(), z.string()]).optional().describe("Optional SQLBot datasource id."),
      data_preview_limit: z.number().int().min(1).max(500).default(50).describe("Maximum preview rows to use."),
      lang: z.string().default(config.defaultLang).describe("zh-CN, zh-TW, en, or ko-KR."),
      chart_timeout_ms: z
        .number()
        .int()
        .min(5000)
        .max(120000)
        .default(config.reportChartTimeoutMs)
        .describe("Timeout for SQLBot native chart generation."),
      prefer_sqlbot_chart: z
        .boolean()
        .default(false)
        .describe("Try SQLBot native chart generation before returning the local fallback report.")
    }
  },
  async (args) => {
    const reportArgs = args;
    const reportWarnings: string[] = [];

    if (reportArgs.prefer_sqlbot_chart) {
      let chartResult: JsonValue | undefined;
      try {
        chartResult = await requestSqlBot("/api/v1/mcp/agent/ask_data", {
          body: withAuth({
            ...reportArgs,
            finish_step: "generate_chart",
            return_img: true,
            include_analysis: true
          }),
          timeoutMs: reportArgs.chart_timeout_ms
        });
      } catch (error) {
        reportWarnings.push(`SQLBot native chart generation failed: ${error instanceof Error ? error.message : String(error)}`);
      }

      const reportData = isJsonObject(chartResult) && isJsonObject(chartResult.data) ? chartResult.data : undefined;
      const chart = reportData && isJsonObject(reportData.chart) ? reportData.chart : {};
      const hasReport = Boolean(
        reportData &&
          (typeof reportData.image_url === "string" ||
            typeof reportData.analysis === "string" ||
            typeof reportData.answer === "string" ||
            (chart && Object.keys(chart).length > 0))
      );

      if (hasReport && reportData) {
        return asText({
          ok: true,
          data: {
            mode: "sqlbot_chart",
            report: {
              title: "SQLBot 自动分析报告",
              analysis: typeof reportData.analysis === "string" ? reportData.analysis : typeof reportData.answer === "string" ? reportData.answer : "",
              conclusion: typeof reportData.answer === "string" ? reportData.answer : typeof reportData.analysis === "string" ? reportData.analysis : "",
              image_url: typeof reportData.image_url === "string" ? reportData.image_url : "",
              chart,
              chart_path: "",
              chart_svg: ""
            },
            ask_result: reportData
          },
          warnings: isJsonObject(chartResult) && Array.isArray(chartResult.warnings) ? chartResult.warnings.filter((warning): warning is string => typeof warning === "string") : []
        });
      }
    }

    const { prefer_sqlbot_chart: _preferSqlbotChart, chart_timeout_ms: _chartTimeoutMs, ...queryReportArgs } = reportArgs;
    const queryResult = await requestSqlBot("/api/v1/mcp/agent/ask_data", {
      body: withAuth({
        ...queryReportArgs,
        finish_step: "query_data",
        return_img: false,
        include_analysis: false
      })
    });
    const warnings = [
      ...reportWarnings,
      ...((isJsonObject(queryResult) && Array.isArray(queryResult.warnings) ? queryResult.warnings : []) as string[]),
      "Generated a local report from SQLBot query data."
    ];

    return asText(buildFallbackReport(queryResult, queryReportArgs, warnings));
  }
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
