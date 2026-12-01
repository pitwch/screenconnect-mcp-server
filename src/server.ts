import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { ServerConfig } from './config.js';
import { loadConfigFromEnv } from './config.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { listEnabledTiers } from './policy/modes.js';
import { hasSessionScope } from './policy/scope.js';
import { registerDestructiveTools } from './tools/destructive.js';
import { LOCAL_READ_ONLY, registerGatedTool } from './tools/helpers.js';
import { registerReadTools } from './tools/read.js';
import { registerWriteTools } from './tools/write.js';
import { SERVER_VERSION } from './version.js';

export function createServer(config: ServerConfig = loadConfigFromEnv()): McpServer {
  const server = new McpServer(
    {
      name: 'screenconnect-mcp-server',
      version: SERVER_VERSION,
    },
    { instructions: SERVER_INSTRUCTIONS },
  );

  registerGatedTool(server, config, 'get_server_info', {
    title: 'Server info',
    description:
      'Local metadata: mode, enabled tiers, effective command status, configured session scope allowlists, and config warnings. Does not call ScreenConnect.',
    tier: 'read',
    annotations: LOCAL_READ_ONLY,
    inputSchema: z.object({}),
    handler: async () => {
      const commandsActive = config.mode === 'destructive' && config.enableCommands;
      const scopeConfigured = hasSessionScope(config);
      const warnings: string[] = [];

      if (config.enableCommands && config.mode !== 'destructive') {
        warnings.push(
          `SCREENCONNECT_ENABLE_COMMANDS=true has no effect while SCREENCONNECT_MODE=${config.mode}; destructive/command tools remain DISABLED unless SCREENCONNECT_MODE=destructive.`,
        );
      }
      if (!scopeConfigured && config.mode !== 'read') {
        warnings.push(
          `No session scope allowlist is configured in ${config.mode} mode (SCREENCONNECT_ALLOW_UNSCOPED_MUTATIONS=true); all sessions across all tenants can be modified.`,
        );
      }

      return {
        name: 'screenconnect-mcp-server',
        version: SERVER_VERSION,
        mode: config.mode,
        enableCommands: config.enableCommands,
        commandsActive,
        commandsStatus: commandsActive
          ? 'enabled (SCREENCONNECT_MODE=destructive and SCREENCONNECT_ENABLE_COMMANDS=true)'
          : config.enableCommands
            ? `disabled (SCREENCONNECT_ENABLE_COMMANDS=true is ignored while SCREENCONNECT_MODE=${config.mode}; destructive tools require SCREENCONNECT_MODE=destructive)`
            : 'disabled (requires SCREENCONNECT_MODE=destructive and SCREENCONNECT_ENABLE_COMMANDS=true)',
        enabledTiers: listEnabledTiers(config.mode, config.enableCommands),
        scopeConfigured,
        allowUnscopedMutations: config.allowUnscopedMutations,
        scope: {
          allowedCustomProperties: config.allowedCustomProperties,
          allowedSessionIdsCount: config.allowedSessionIds.length,
          allowedNamePrefixes: config.allowedNamePrefixes,
          allowedGroups: config.allowedGroups,
        },
        allowedGroupsConfigured: config.allowedGroups.length > 0,
        allowedGroupCount: config.allowedGroups.length,
        warnings,
        transport: config.transport,
        baseUrlHost: safeHost(config.baseUrl),
        extensionId: config.extensionId,
      };
    },
  });

  registerReadTools(server, config);
  registerWriteTools(server, config);
  registerDestructiveTools(server, config);

  return server;
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return '[invalid]';
  }
}
