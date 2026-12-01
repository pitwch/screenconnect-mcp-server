import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { resolveEffectiveOrigin } from './client/screenconnect-client.js';
import type { ServerConfig } from './config.js';
import { loadConfigFromEnv } from './config.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import {
  describeCommandsStatus,
  isCommandsActive,
  listEnabledTiers,
} from './policy/modes.js';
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
      'Local metadata: mode, enabled tiers, effective command status, configured session scope allowlists, effective Origin header, and config warnings. Does not call ScreenConnect.',
    tier: 'read',
    annotations: LOCAL_READ_ONLY,
    inputSchema: z.object({}),
    handler: async () => {
      const commandsActive = isCommandsActive(config.mode, config.enableCommands);
      const scopeConfigured = hasSessionScope(config);
      const effectiveOrigin = resolveEffectiveOrigin(config.baseUrl, config.origin);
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
        commandsStatus: describeCommandsStatus(config.mode, config.enableCommands),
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
        originHeader: effectiveOrigin.value,
        originSource: effectiveOrigin.source,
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
