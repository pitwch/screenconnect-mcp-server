import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { ServerConfig } from '../config.js';
import { hasSessionScope } from '../policy/scope.js';
import { createServer } from '../server.js';
import { SERVER_VERSION } from '../version.js';

export async function startStdio(config: ServerConfig): Promise<void> {
  const commandsActive = config.mode === 'destructive' && config.enableCommands;
  const scoped = hasSessionScope(config);
  void serveStdio(() => createServer(config));
  console.error(
    `screenconnect-mcp-server ${SERVER_VERSION} on stdio (mode=${config.mode}, commandsActive=${commandsActive}, scoped=${scoped})`,
  );
  if (config.enableCommands && config.mode !== 'destructive') {
    console.error(
      `WARNING: SCREENCONNECT_ENABLE_COMMANDS=true is ignored while SCREENCONNECT_MODE=${config.mode}; destructive tools remain disabled.`,
    );
  }
}
