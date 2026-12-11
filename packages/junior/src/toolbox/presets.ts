/** Curated Remote MCP servers that an Admin can add from the Toolbox. */

/** How Junior authenticates to a Remote MCP server. */
export type ToolboxAuthMode = "oauth" | "bearer" | "none";

/** Where a preset fits in the Toolbox. */
export type ToolboxPresetCategory =
  | "code"
  | "data"
  | "docs"
  | "infrastructure"
  | "observability"
  | "payments"
  | "productivity"
  | "support";

/** Steps that get the credential a preset needs. */
export interface ToolboxConnectionGuide {
  steps: string[];
  tokenUrl?: string;
  tokenUrlLabel?: string;
}

/** One curated Remote MCP server. */
export interface ToolboxPreset {
  key: string;
  title: string;
  description: string;
  category: ToolboxPresetCategory;
  sourceUrl: string;
  authMode: ToolboxAuthMode;
  /** A Junior plugin that covers the same provider, when one exists. */
  nativePluginName?: string;
  connectionGuide?: ToolboxConnectionGuide;
}

const OAUTH_STEPS = [
  "Click Save & Connect.",
  "Sign in and approve access. The agent registers its own OAuth client, so there is nothing to create first.",
  "The agent uses this one connection for the whole team.",
];

/** The built-in Toolbox presets, sorted by title. */
export const TOOLBOX_PRESETS: readonly ToolboxPreset[] = [
  {
    key: "airtable",
    title: "Airtable",
    description: "Read and update Airtable bases, tables, and records.",
    category: "data",
    sourceUrl: "https://mcp.airtable.com/mcp",
    authMode: "oauth",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "atlassian",
    title: "Atlassian",
    description: "Search and update Jira issues and Confluence pages.",
    category: "productivity",
    sourceUrl: "https://mcp.atlassian.com/v1/mcp",
    authMode: "oauth",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "cloudflare",
    title: "Cloudflare Docs",
    description: "Search the Cloudflare developer documentation.",
    category: "infrastructure",
    sourceUrl: "https://docs.mcp.cloudflare.com/mcp",
    authMode: "none",
    nativePluginName: "cloudflare",
  },
  {
    key: "context7",
    title: "Context7",
    description: "Current library and framework documentation for code work.",
    category: "docs",
    sourceUrl: "https://mcp.context7.com/mcp",
    authMode: "none",
  },
  {
    key: "deepwiki",
    title: "DeepWiki",
    description: "Ask questions about public GitHub repositories.",
    category: "docs",
    sourceUrl: "https://mcp.deepwiki.com/mcp",
    authMode: "none",
  },
  {
    key: "firecrawl",
    title: "Firecrawl",
    description: "Scrape, crawl, and search web pages as clean markdown.",
    category: "data",
    sourceUrl: "https://mcp.firecrawl.dev/mcp",
    authMode: "bearer",
    connectionGuide: {
      steps: ["Create a Firecrawl API key.", "Paste it as the bearer token."],
      tokenUrl: "https://www.firecrawl.dev/app/api-keys",
      tokenUrlLabel: "Firecrawl API keys",
    },
  },
  {
    key: "github-mcp",
    title: "GitHub MCP",
    description:
      "GitHub's hosted MCP server for repositories, issues, and PRs.",
    category: "code",
    sourceUrl: "https://api.githubcopilot.com/mcp/",
    authMode: "bearer",
    nativePluginName: "github",
    connectionGuide: {
      steps: [
        "Create a fine-grained personal access token for the repositories to share.",
        "Paste it as the bearer token.",
      ],
      tokenUrl: "https://github.com/settings/personal-access-tokens/new",
      tokenUrlLabel: "New GitHub token",
    },
  },
  {
    key: "intercom",
    title: "Intercom",
    description: "Search Intercom conversations and contacts.",
    category: "support",
    sourceUrl: "https://mcp.intercom.com/mcp",
    authMode: "oauth",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "laravel-cloud",
    title: "Laravel Cloud",
    description:
      "Laravel Cloud apps, environments, deployments, logs, and resources.",
    category: "infrastructure",
    sourceUrl: "https://cloud.laravel.com/mcp",
    authMode: "oauth",
    nativePluginName: "laravel-cloud",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "linear",
    title: "Linear",
    description: "Find, create, and update Linear issues and projects.",
    category: "productivity",
    sourceUrl: "https://mcp.linear.app/mcp",
    authMode: "oauth",
    nativePluginName: "linear",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "neon",
    title: "Neon",
    description: "Manage Neon Postgres projects, branches, and queries.",
    category: "infrastructure",
    sourceUrl: "https://mcp.neon.tech/mcp",
    authMode: "oauth",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "notion",
    title: "Notion",
    description: "Search and edit Notion pages and databases.",
    category: "productivity",
    sourceUrl: "https://mcp.notion.com/mcp",
    authMode: "oauth",
    nativePluginName: "notion",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "sentry-mcp",
    title: "Sentry MCP",
    description: "Sentry's hosted MCP server for issues, events, and traces.",
    category: "observability",
    sourceUrl: "https://mcp.sentry.dev/mcp",
    authMode: "oauth",
    nativePluginName: "sentry",
    connectionGuide: { steps: OAUTH_STEPS },
  },
  {
    key: "stripe",
    title: "Stripe",
    description: "Look up Stripe customers, payments, and subscriptions.",
    category: "payments",
    sourceUrl: "https://mcp.stripe.com",
    authMode: "bearer",
    nativePluginName: "stripe",
    connectionGuide: {
      steps: [
        "In Stripe, create a restricted key with Read access, in the mode to inspect: live or test.",
        "Paste the key, which starts with rk_, into Bearer token. Stripe's MCP server takes the API key as its bearer token.",
      ],
      tokenUrl: "https://dashboard.stripe.com/apikeys",
      tokenUrlLabel: "Stripe API keys",
    },
  },
  {
    key: "vercel-mcp",
    title: "Vercel",
    description: "Read Vercel projects, deployments, and logs.",
    category: "infrastructure",
    sourceUrl: "https://mcp.vercel.com",
    authMode: "oauth",
    nativePluginName: "vercel",
    connectionGuide: { steps: OAUTH_STEPS },
  },
];

/** Find one built-in preset by key. */
export function findToolboxPreset(key: string): ToolboxPreset | undefined {
  return TOOLBOX_PRESETS.find((preset) => preset.key === key);
}
