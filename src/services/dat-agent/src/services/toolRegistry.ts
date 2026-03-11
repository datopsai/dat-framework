// ============================================================================
// Tool Registry — Trust-gated tool filtering
// Manages available tools and filters them by sandbox level
// Supports built-in MCP servers + external connected apps
// ============================================================================

import { MCPToolDefinition, SandboxLevel, LLMToolDefinition } from '../types';
import { FILESYSTEM_TOOLS } from '../mcp-servers/filesystem';
import { SHELL_TOOLS } from '../mcp-servers/shell';
import { WEB_TOOLS } from '../mcp-servers/web';
import { HTTP_TOOLS } from '../mcp-servers/http';
import { EMAIL_TOOLS } from '../mcp-servers/email';
import { DELEGATION_TOOLS } from '../mcp-servers/delegation';
import { BROWSER_TOOLS } from '../mcp-servers/browser';
import { MEMORY_TOOLS } from '../mcp-servers/memory';
import { SKILLS_TOOLS } from '../mcp-servers/skills';
import { CREDENTIALS_TOOLS } from '../mcp-servers/credentials';
import { SKILL_BUILDER_TOOLS } from '../mcp-servers/skillBuilder';

const SANDBOX_ORDER: Record<SandboxLevel, number> = {
  STRICT: 0,
  ADAPTIVE: 1,
  OPEN: 2,
};

/** Built-in server names (not external) */
const BUILTIN_SERVERS = new Set(['filesystem', 'shell', 'web', 'http', 'email', 'delegation', 'browser', 'memory', 'skills', 'credentials', 'skillBuilder']);

/**
 * Maximum tool definitions for lightweight models (Gemini Flash-Lite, Haiku, GPT-4o-mini).
 * Too many functionDeclarations causes "schema shock" — the model ignores all tools
 * and answers directly. 20 is the sweet spot: enough for orchestration + compound skills
 * while staying within the model's attention budget.
 */
const MAX_LIGHTWEIGHT_TOOLS = 25;

/**
 * Priority order for lightweight model tool selection.
 * Higher priority servers get their tools included first.
 * Delegation and key compound skills are most important for orchestrator agents.
 *
 * Note: 'skills' server has 24 tools which alone exceeds the cap. That's fine —
 * we include as many skills as fit after delegation, then fleet restriction will
 * remove search/email skills that overlap with specialist agents anyway.
 */
const LIGHTWEIGHT_SERVER_PRIORITY: string[] = [
  'delegation',   // Fleet delegation (delegate_task, discover_agents) — orchestrator MUST have these
  'memory',       // recall, remember — important for context
  'skills',       // Compound skills (plan_meals, search_apartments, etc.)
  'skillBuilder', // build_skill, test_skill — user-built tools
  'web',          // web_search, fetch_url — common tasks
  'browser',      // browse_url, screenshot — web automation
  'email',        // send_email, read_inbox
  'http',         // http_get, http_request
  'filesystem',   // read_file, list_directory — least important for orchestrator
  'shell',        // execute_command
  'credentials',  // list_credentials, verify_credential
];

/**
 * Configurable server selection via AGENT_ENABLED_SERVERS env var.
 * Comma-separated list of built-in server names to enable.
 * If empty/unset, all servers are enabled (backward compatible).
 * Example: AGENT_ENABLED_SERVERS=filesystem,web,http,browser,memory,delegation
 */
const ENABLED_SERVERS_ENV = process.env.AGENT_ENABLED_SERVERS || '';

interface RegisteredServer {
  name: string;
  tools: MCPToolDefinition[];
}

export class ToolRegistry {
  private servers: Map<string, RegisteredServer> = new Map();
  private externalServers: Set<string> = new Set();
  private dynamicSkills: Set<string> = new Set();

  constructor() {
    // Map of all available built-in servers
    const ALL_SERVERS: Record<string, MCPToolDefinition[]> = {
      filesystem: FILESYSTEM_TOOLS,
      shell: SHELL_TOOLS,
      web: WEB_TOOLS,
      http: HTTP_TOOLS,
      email: EMAIL_TOOLS,
      delegation: DELEGATION_TOOLS,
      browser: BROWSER_TOOLS,
      memory: MEMORY_TOOLS,
      skills: SKILLS_TOOLS,
      credentials: CREDENTIALS_TOOLS,
      skillBuilder: SKILL_BUILDER_TOOLS,
    };

    // Determine which servers to register (env var or all)
    const enabledList = ENABLED_SERVERS_ENV
      ? ENABLED_SERVERS_ENV.split(',').map(s => s.trim()).filter(Boolean)
      : Object.keys(ALL_SERVERS);

    for (const name of enabledList) {
      if (ALL_SERVERS[name]) {
        this.registerServer(name, ALL_SERVERS[name]);
      }
    }
  }

  /**
   * Register an MCP server's tools.
   */
  registerServer(name: string, tools: MCPToolDefinition[]): void {
    this.servers.set(name, { name, tools });
  }

  /**
   * Register an external connected app's tools.
   * Tool names are kept as-is; the server name IS the app name (e.g. "slack").
   * The registry tracks which servers are external for routing.
   */
  registerExternalApp(appName: string, tools: MCPToolDefinition[]): void {
    this.servers.set(appName, { name: appName, tools });
    this.externalServers.add(appName);
  }

  /**
   * Remove all registered external app servers.
   * Called before re-registering per-task to ensure fresh state.
   */
  clearExternalApps(): void {
    for (const name of this.externalServers) {
      this.servers.delete(name);
    }
    this.externalServers.clear();
  }

  /**
   * Check if a server name refers to an external connected app.
   */
  isExternalServer(serverName: string): boolean {
    return this.externalServers.has(serverName);
  }

  /**
   * Register a dynamic skill as a tool.
   * Dynamic skills are agent-generated pipeline tools, registered per-task
   * from the DB. Tracked separately from external apps for routing.
   */
  registerDynamicSkill(name: string, tool: MCPToolDefinition): void {
    // Register under 'dynamicSkill' server name with the skill name as a sub-key
    // Each dynamic skill is its own pseudo-server: "dynamicSkill:{name}"
    const serverKey = `dynamicSkill:${name}`;
    this.servers.set(serverKey, { name: serverKey, tools: [tool] });
    this.dynamicSkills.add(serverKey);
  }

  /**
   * Remove all registered dynamic skills.
   * Called per-task before re-registering from DB.
   */
  clearDynamicSkills(): void {
    for (const name of this.dynamicSkills) {
      this.servers.delete(name);
    }
    this.dynamicSkills.clear();
  }

  /**
   * Unregister a single dynamic skill by name.
   * Called when a skill is disabled/removed mid-task.
   */
  unregisterDynamicSkill(name: string): void {
    const serverKey = `dynamicSkill:${name}`;
    this.servers.delete(serverKey);
    this.dynamicSkills.delete(serverKey);
  }

  /**
   * Check if a server name refers to a dynamic skill.
   */
  isDynamicSkill(serverName: string): boolean {
    return this.dynamicSkills.has(serverName);
  }

  /**
   * Get the skill name from a dynamic skill server key.
   * "dynamicSkill:scrape_daft_ie" → "scrape_daft_ie"
   */
  getDynamicSkillName(serverKey: string): string | null {
    if (!serverKey.startsWith('dynamicSkill:')) return null;
    return serverKey.slice('dynamicSkill:'.length);
  }

  /**
   * Get all tools available at the given sandbox level.
   * Tools are filtered by their minSandboxLevel requirement.
   */
  getAvailableTools(sandboxLevel: SandboxLevel): Array<{ server: string; tool: MCPToolDefinition }> {
    const currentLevel = SANDBOX_ORDER[sandboxLevel];
    const available: Array<{ server: string; tool: MCPToolDefinition }> = [];

    for (const [serverName, server] of this.servers) {
      for (const tool of server.tools) {
        const toolLevel = SANDBOX_ORDER[tool.minSandboxLevel || 'STRICT'];
        if (currentLevel >= toolLevel) {
          available.push({ server: serverName, tool });
        }
      }
    }

    return available;
  }

  /**
   * Check if a specific tool is available at the given sandbox level.
   */
  isToolAvailable(serverName: string, toolName: string, sandboxLevel: SandboxLevel): boolean {
    const server = this.servers.get(serverName);
    if (!server) return false;

    const tool = server.tools.find(t => t.name === toolName);
    if (!tool) return false;

    const currentLevel = SANDBOX_ORDER[sandboxLevel];
    const toolLevel = SANDBOX_ORDER[tool.minSandboxLevel || 'STRICT'];
    return currentLevel >= toolLevel;
  }

  /**
   * Get a specific tool definition.
   */
  getTool(serverName: string, toolName: string): MCPToolDefinition | null {
    const server = this.servers.get(serverName);
    if (!server) return null;
    return server.tools.find(t => t.name === toolName) || null;
  }

  /**
   * Fuzzy resolve a tool when exact match fails.
   * Handles LLM hallucinations like "email/send_message" → "email-microsoft/send_message".
   * Returns { server, tool, toolDef } if found, null otherwise.
   */
  fuzzyResolveTool(serverName: string, toolName: string): { server: string; tool: string; toolDef: MCPToolDefinition } | null {
    // Strategy 0: underscore/hyphen normalization (dat_desktop → dat-desktop)
    // LLMs naturally use underscores in identifiers, but Connected Apps use hyphens
    const normalized = serverName.replace(/_/g, '-');
    if (normalized !== serverName && this.servers.has(normalized)) {
      const serverData = this.servers.get(normalized)!;
      const toolDef = serverData.tools.find(t => t.name === toolName);
      if (toolDef) {
        return { server: normalized, tool: toolName, toolDef };
      }
    }

    // Strategy 1: server name is a prefix of an actual server (email → email-microsoft)
    for (const [registeredServer, serverData] of this.servers.entries()) {
      if (registeredServer.startsWith(serverName + '-') || registeredServer.startsWith(serverName + '_')) {
        const toolDef = serverData.tools.find(t => t.name === toolName);
        if (toolDef) {
          return { server: registeredServer, tool: toolName, toolDef };
        }
      }
    }

    // Strategy 2: tool name contains the server prefix (web_search/web_search → web/web_search)
    for (const [registeredServer, serverData] of this.servers.entries()) {
      if (toolName.startsWith(registeredServer + '_') || toolName.startsWith(registeredServer + '/')) {
        const actualToolName = toolName.slice(registeredServer.length + 1);
        const toolDef = serverData.tools.find(t => t.name === actualToolName);
        if (toolDef) {
          return { server: registeredServer, tool: actualToolName, toolDef };
        }
      }
    }

    // Strategy 3: dynamic skill resolution
    // LLM may use "dynamicSkill:name" as server, or use a hallucinated server name
    // but the tool name matches a registered dynamic skill
    if (serverName.startsWith('dynamicSkill:')) {
      // Server is already in dynamic skill format — check if registered
      if (this.dynamicSkills.has(serverName)) {
        const serverData = this.servers.get(serverName)!;
        const toolDef = serverData.tools.find(t => t.name === toolName);
        if (toolDef) {
          return { server: serverName, tool: toolName, toolDef };
        }
      }
    }
    // Check if toolName matches any dynamic skill's tool name
    for (const dsKey of this.dynamicSkills) {
      const serverData = this.servers.get(dsKey);
      if (serverData) {
        const toolDef = serverData.tools.find(t => t.name === toolName);
        if (toolDef) {
          return { server: dsKey, tool: toolName, toolDef };
        }
      }
    }

    return null;
  }

  /**
   * Build tool definitions for native LLM tool calling APIs.
   * Returns provider-agnostic LLMToolDefinition[] with bare tool names + server mapping.
   * Used by Anthropic (tools), OpenAI (functions), and Gemini (functionDeclarations).
   *
   * Deduplicates tool names: built-in tools keep bare names (e.g., "read_file"),
   * external/dynamic tools with conflicting names get prefixed (e.g., "dat_desktop__read_file").
   * This prevents Gemini "Duplicate function declaration" errors.
   */
  buildToolDefinitions(sandboxLevel: SandboxLevel, excludeServers?: Set<string>): LLMToolDefinition[] {
    let available = this.getAvailableTools(sandboxLevel);
    if (excludeServers) {
      available = available.filter(({ server }) => !excludeServers.has(server));
    }

    // Deduplicate: track seen names, prefix collisions from external/dynamic servers
    const seenNames = new Set<string>();
    const defs: LLMToolDefinition[] = [];

    // Pass 1: built-in servers first (they keep bare names)
    for (const { server, tool } of available) {
      if (!this.externalServers.has(server) && !this.dynamicSkills.has(server)) {
        seenNames.add(tool.name);
        defs.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          serverName: server,
        });
      }
    }

    // Pass 2: external + dynamic servers (prefix if name collision)
    for (const { server, tool } of available) {
      if (this.externalServers.has(server) || this.dynamicSkills.has(server)) {
        let name = tool.name;
        if (seenNames.has(name)) {
          // Prefix with server name: "dat-desktop" → "dat_desktop__read_file"
          name = `${server.replace(/-/g, '_')}__${tool.name}`;
        }
        seenNames.add(name);

        // Use clean label for dynamic skills (avoid confusing LLM with server key format)
        const label = this.dynamicSkills.has(server) ? 'Custom Skill' : server;
        defs.push({
          name,
          description: `[${label}] ${tool.description}`,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          serverName: server,
        });
      }
    }

    return defs;
  }

  /**
   * Build tool definitions optimized for lightweight models (Gemini Flash-Lite, etc.).
   * Excludes external Connected Apps and caps total tools at MAX_LIGHTWEIGHT_TOOLS.
   *
   * Lightweight models suffer "schema shock" when given too many functionDeclarations.
   * With 46+ tools, Gemini Flash-Lite returns text answers ignoring all tool calls.
   * Capping at 20 tools with priority ordering ensures the model can actually use them.
   *
   * Priority: compound skills > delegation > memory > web > browser > email > rest.
   * Dynamic skills always included (users explicitly built them).
   * External Connected Apps excluded (listed in system prompt, text fallback routes them).
   */
  buildLightweightToolDefinitions(sandboxLevel: SandboxLevel, excludeServers?: Set<string>): LLMToolDefinition[] {
    let available = this.getAvailableTools(sandboxLevel);
    if (excludeServers) {
      available = available.filter(({ server }) => !excludeServers.has(server));
    }

    // Group tools by server (excluding external Connected Apps)
    const serverTools = new Map<string, Array<{ server: string; tool: MCPToolDefinition }>>();
    const dynamicSkillDefs: LLMToolDefinition[] = [];

    for (const { server, tool } of available) {
      if (this.externalServers.has(server)) continue;

      if (this.dynamicSkills.has(server)) {
        // Dynamic skills always included (user-built, max 20 per org)
        dynamicSkillDefs.push({
          name: tool.name,
          description: `[Custom Skill] ${tool.description}`,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          serverName: server,
        });
      } else {
        if (!serverTools.has(server)) serverTools.set(server, []);
        serverTools.get(server)!.push({ server, tool });
      }
    }

    // Add tools in priority order until cap is reached
    const defs: LLMToolDefinition[] = [...dynamicSkillDefs];
    const budget = MAX_LIGHTWEIGHT_TOOLS - defs.length;

    for (const serverName of LIGHTWEIGHT_SERVER_PRIORITY) {
      if (defs.length >= MAX_LIGHTWEIGHT_TOOLS) break;
      const tools = serverTools.get(serverName);
      if (!tools) continue;

      for (const { tool } of tools) {
        if (defs.length >= MAX_LIGHTWEIGHT_TOOLS) break;
        defs.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          serverName,
        });
      }
    }

    // Also include any servers not in priority list (future-proofing)
    for (const [serverName, tools] of serverTools) {
      if (LIGHTWEIGHT_SERVER_PRIORITY.includes(serverName)) continue;
      for (const { tool } of tools) {
        if (defs.length >= MAX_LIGHTWEIGHT_TOOLS) break;
        defs.push({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
          serverName,
        });
      }
    }

    // Include external Connected App tools (dat-desktop, etc.)
    // These are critical — they provide access to the user's local machine.
    // Use same dedup prefix logic as buildToolDefinitions().
    const seenNames = new Set(defs.map(d => d.name));
    for (const { server, tool } of available) {
      if (!this.externalServers.has(server)) continue;
      let name = tool.name;
      if (seenNames.has(name)) {
        name = `${server.replace(/-/g, '_')}__${tool.name}`;
      }
      seenNames.add(name);
      defs.push({
        name,
        description: `[${server}] ${tool.description}`,
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        serverName: server,
      });
    }

    return defs;
  }

  /**
   * Build the tools section for the LLM system prompt.
   */
  buildToolPrompt(sandboxLevel: SandboxLevel, excludeServers?: Set<string>): string {
    let available = this.getAvailableTools(sandboxLevel);
    if (excludeServers) {
      available = available.filter(({ server }) => !excludeServers.has(server));
    }

    if (available.length === 0) {
      return 'No tools available at your current trust level.';
    }

    return available.map(({ server, tool }) => {
      const params = tool.inputSchema?.properties
        ? Object.entries(tool.inputSchema.properties as Record<string, any>)
            .map(([key, val]) => `  - ${key}: ${val.description || val.type || 'any'}`)
            .join('\n')
        : '  (no parameters)';

      const badge = this.externalServers.has(server)
        ? ' [External]'
        : this.dynamicSkills.has(server)
          ? ' [Custom Skill]'
          : '';

      // For dynamic skills, use bare tool name (not the internal server key)
      // to match the native tool definition name the LLM will actually call
      const displayName = this.dynamicSkills.has(server)
        ? tool.name
        : `${server}/${tool.name}`;

      return [
        `### ${displayName}${badge}`,
        `Description: ${tool.description}`,
        `Risk Level: ${tool.riskLevel}`,
        `Parameters:\n${params}`,
      ].join('\n');
    }).join('\n\n');
  }

  /**
   * Get all registered server names.
   */
  getServerNames(): string[] {
    return Array.from(this.servers.keys());
  }

  /**
   * Get all tools for a specific server.
   */
  getServerTools(serverName: string): MCPToolDefinition[] {
    const server = this.servers.get(serverName);
    return server?.tools || [];
  }

  /**
   * Get list of external server names currently registered.
   */
  getExternalServerNames(): string[] {
    return Array.from(this.externalServers);
  }
}

// ============================================================================
// Module-level singleton accessor
// Allows MCP servers (e.g. skillBuilder) to register tools into the live
// registry without circular imports. Same pattern as setRegisteredExternalNames
// in llmProvider.ts.
// ============================================================================

let _activeRegistry: ToolRegistry | null = null;

/** Set the active tool registry instance. Called once by the Orchestrator constructor. */
export function setActiveRegistry(registry: ToolRegistry): void {
  _activeRegistry = registry;
}

/** Get the active tool registry instance. Returns null if not yet initialized. */
export function getActiveRegistry(): ToolRegistry | null {
  return _activeRegistry;
}
