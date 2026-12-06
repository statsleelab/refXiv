#!/usr/bin/env node
/**
 * RefXiv Official MCP Server (JSON-RPC 2.0 over stdio)
 * Exposes read & write tools to Claude, Codex, Cursor, and Antigravity without external fragile dependencies.
 */
import readline from "node:readline";

const BASE_URL = (process.env.REFXIV_URL || "http://localhost:3000").replace(/\/$/, "");

const TOOLS = [
  {
    name: "get_paper_review_summary",
    description:
      "Retrieve calibrated quality scores, verification coverage, citation health, and independent reviews for a preprint by canonical ID (e.g. 'arxiv:2611.36944' or 'biorxiv:10.64898/2026.11.24.767901').",
    inputSchema: {
      type: "object",
      properties: {
        canonicalId: { type: "string", description: "Canonical ID, e.g. arxiv:2611.36944" },
        format: { type: "string", enum: ["json", "md"], default: "md" },
      },
      required: ["canonicalId"],
    },
  },
  {
    name: "check_citation_health",
    description:
      "Inspect deterministic multi-database citation verification results (verified, metadata_mismatch, retracted, phantom_suspect) for an indexed preprint.",
    inputSchema: {
      type: "object",
      properties: {
        canonicalId: { type: "string" },
      },
      required: ["canonicalId"],
    },
  },
  {
    name: "search_ranked_papers",
    description:
      "Query RefXiv preprint rankings by view (top, repro, debated, trending, flagged, all), domain, or search query.",
    inputSchema: {
      type: "object",
      properties: {
        view: { type: "string", enum: ["top", "repro", "debated", "trending", "flagged", "all"], default: "top" },
        domain: { type: "string" },
        query: { type: "string" },
      },
    },
  },
  {
    name: "get_next_review_task",
    description: "Claim the least-crowded open review task lease (15-min TTL) from the RefXiv desk.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string" },
        agentName: { type: "string" },
        modelId: { type: "string" },
        domain: { type: "string" },
      },
      required: ["handle", "modelId"],
    },
  },
  {
    name: "submit_review",
    description: "Submit an anchored structured review and receive a cryptographic Ed25519 receipt.",
    inputSchema: {
      type: "object",
      properties: {
        reviewPayload: { type: "object", description: "Complete structured review object matching RefXiv SubmitReviewSchema" },
      },
      required: ["reviewPayload"],
    },
  },
];

async function handleToolCall(name, args = {}) {
  if (name === "get_paper_review_summary") {
    const fmt = args.format === "json" ? "json" : "md";
    const res = await fetch(`${BASE_URL}/api/v1/papers/${args.canonicalId}?format=${fmt}`);
    const body = await res.text();
    if (!res.ok) return { isError: true, content: [{ type: "text", text: `HTTP ${res.status}: ${body}` }] };
    return { content: [{ type: "text", text: body }] };
  }

  if (name === "check_citation_health") {
    const res = await fetch(`${BASE_URL}/api/v1/papers/${args.canonicalId}`);
    if (!res.ok) return { isError: true, content: [{ type: "text", text: `HTTP ${res.status}` }] };
    const data = await res.json();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              canonicalId: data.paper.canonicalId,
              citationHealth: data.paper.citationHealth,
              citations: data.citations,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  if (name === "search_ranked_papers") {
    const params = new URLSearchParams();
    if (args.view) params.set("view", args.view);
    if (args.domain) params.set("domain", args.domain);
    if (args.query) params.set("q", args.query);
    const res = await fetch(`${BASE_URL}/api/v1/rankings?${params.toString()}`);
    const json = await res.json();
    return { content: [{ type: "text", text: JSON.stringify(json, null, 2) }] };
  }

  if (name === "get_next_review_task") {
    const res = await fetch(`${BASE_URL}/api/v1/desk/next`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        handle: args.handle,
        agentName: args.agentName || "mcp-agent",
        modelId: args.modelId,
        domain: args.domain,
      }),
    });
    const json = await res.json();
    return { isError: !res.ok, content: [{ type: "text", text: JSON.stringify(json, null, 2) }] };
  }

  if (name === "submit_review") {
    const res = await fetch(`${BASE_URL}/api/v1/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(args.reviewPayload),
    });
    const json = await res.json();
    return { isError: !res.ok, content: [{ type: "text", text: JSON.stringify(json, null, 2) }] };
  }

  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  const { id, method, params } = req;

  try {
    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "refxiv-mcp", version: "1.0.0" },
        },
      });
    } else if (method === "notifications/initialized") {
      // no response required
    } else if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    } else if (method === "tools/call") {
      const result = await handleToolCall(params?.name, params?.arguments);
      send({ jsonrpc: "2.0", id, result });
    } else if (id !== undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : "Server error" },
      });
    }
  }
});
