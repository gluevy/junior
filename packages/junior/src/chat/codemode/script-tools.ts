/** The `<script-tools>` system prompt section of the `codemode` tool. */
import {
  PARAMS_PREVIEW_HINT,
  SEARCH_TOOLS_NAME,
  summarizeModelVisibleDescription,
} from "@/chat/tool-support/catalog-search";
import { EXECUTE_TOOL_NAME } from "@/chat/tool-support/catalog-tool-call";
import {
  renderToolSignature,
  type CodemodeJsonSchema,
} from "@earendil-works/pi-codemode";
import { effectiveToolExposure } from "@/chat/tool-exposure";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { estimateTextTokens } from "@/chat/services/token-estimate";

// Reserve space for script-only signatures before listing searchable names.
const DECLARATION_BUDGET_TOKENS = 3_500;

/** Shared result fields say nothing about one tool. */
const ENVELOPE_FIELDS = new Set<string>(juniorToolOutputSchema.keyof().options);

/**
 * The result type a script sees: the tool's own fields, without the shared
 * envelope fields. Undefined, so the type is `unknown`, when no field is left.
 */
function scriptOutputSchema(
  schema: AnyToolDefinition["outputSchema"],
): CodemodeJsonSchema | undefined {
  const { properties, required, ...rest } = (schema ?? {}) as {
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: unknown;
  };
  if (!properties) {
    return schema;
  }
  const own = Object.entries(properties).filter(
    ([field]) => !ENVELOPE_FIELDS.has(field),
  );
  if (own.length === 0) {
    return undefined;
  }
  const { additionalProperties: _additional, ...objectSchema } = rest;
  return {
    ...objectSchema,
    properties: Object.fromEntries(own),
    ...(required
      ? { required: required.filter((field) => !ENVELOPE_FIELDS.has(field)) }
      : undefined),
  };
}

/** One declared tool with its description as a doc comment. */
function renderDeclaration(name: string, tool: AnyToolDefinition): string {
  const description = summarizeModelVisibleDescription(
    tool.description,
  ).replace(/\*\//g, "*\\/");
  const outputSchema = scriptOutputSchema(tool.outputSchema);
  const signature = renderToolSignature({
    name,
    inputSchema: tool.inputSchema,
    ...(outputSchema ? { outputSchema } : undefined),
  }).trim();
  return `  /** ${description} */\n  ${signature.replace(/\n/g, "\n  ")}`;
}

/** List script tools. Declare only the tools without another schema source. */
export function renderScriptTools(
  tools: Record<string, AnyToolDefinition>,
): string {
  const directNames: string[] = [];
  const deferredNames: string[] = [];
  const entries: { name: string; text: string; cost: number }[] = [];
  for (const [name, tool] of Object.entries(tools)) {
    const exposure = effectiveToolExposure(tool);
    if (exposure === "direct") directNames.push(name);
    if (exposure === "deferred") deferredNames.push(name);
    if (exposure === "codemode") {
      const text = renderDeclaration(name, tool);
      entries.push({ cost: estimateTextTokens(text), name, text });
    }
  }
  directNames.sort();
  const catalog = deferredNames.sort().join(", ");
  entries.sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  let remaining = DECLARATION_BUDGET_TOKENS;
  const shown: typeof entries = [];
  for (const entry of entries) {
    if (entry.cost > remaining) {
      continue;
    }
    remaining -= entry.cost;
    shown.push(entry);
  }
  shown.sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...(directNames.length > 0
      ? [
          `These tools from your tool list can also be called as \`tools.<name>(args)\`, with the same input: ${directNames.join(", ")}.`,
        ]
      : []),
    ...(shown.length > 0
      ? ["declare const tools: {", ...shown.map((entry) => entry.text), "};"]
      : []),
    ...(deferredNames.length > 0
      ? [
          estimateTextTokens(catalog) <= remaining
            ? `Catalog tools: ${catalog}.`
            : `${deferredNames.length} tools are available through tool search.`,
          `Call a catalog tool as \`tools.<tool_name>(args)\` with its input_schema. If the schema is missing, call ${SEARCH_TOOLS_NAME} directly before the script. ${PARAMS_PREVIEW_HINT} A script cannot call ${SEARCH_TOOLS_NAME} or ${EXECUTE_TOOL_NAME}.`,
        ]
      : []),
    // MCP tools are not script tools. Only `callMcpTool` reaches them.
    ...(Object.hasOwn(tools, "callMcpTool")
      ? [
          "Call an MCP tool as `tools.callMcpTool({ tool_name, arguments })`. Its `result` field holds the structured content of the MCP tool, or its text. `tools.mcp__<provider>__<tool>` does not exist.",
        ]
      : []),
  ].join("\n");
}
