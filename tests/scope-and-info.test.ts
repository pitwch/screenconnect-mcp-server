import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetSharedClient } from '../src/client/screenconnect-client.js';
import type { ServerConfig } from '../src/config.js';
import {
  buildScopeFilterClause,
  isSessionInScope,
  parseAllowedCustomProperties,
} from '../src/policy/scope.js';
import { createServer } from '../src/server.js';

const ALLOWED_SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION_ID = '22222222-2222-4222-8222-222222222222';

function baseConfig(over: Partial<ServerConfig> = {}): ServerConfig {
  return {
    baseUrl: 'https://control.example.com',
    apiSecret: 'secret',
    extensionId: '2d558935-686a-4bd0-9991-07539f5fe749',
    allowedGroups: [],
    allowedCustomProperties: {},
    allowedSessionIds: [],
    allowedNamePrefixes: [],
    allowUnscopedMutations: false,
    mode: 'read',
    enableCommands: false,
    timeoutMs: 5000,
    maxCommandOutputChars: 16000,
    maxResponseBytes: 10_485_760,
    transport: 'stdio',
    httpHost: '127.0.0.1',
    httpPort: 8080,
    httpAllowedOrigins: [],
    ...over,
  };
}

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

async function invokeTool(
  server: ReturnType<typeof createServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ payload: Record<string, unknown>; isError: boolean }> {
  const registered = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (args: Record<string, unknown>) => Promise<ToolResult> }>;
    }
  )._registeredTools[name];
  if (!registered) {
    throw new Error(`Tool ${name} is not registered`);
  }
  const res = await registered.handler(args);
  const text = res.content[0]?.text ?? '{}';
  return { payload: JSON.parse(text) as Record<string, unknown>, isError: Boolean(res.isError) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSharedClient();
});

describe('session scope policy', () => {
  it('parses custom property rules including company names with commas', () => {
    expect(parseAllowedCustomProperties('1=Pedrett IT+Web AG, 1=Acme, Inc., 4=Server')).toEqual({
      '1': ['Pedrett IT+Web AG', 'Acme, Inc.'],
      '4': ['Server'],
    });
  });

  it('builds upstream filter clauses combining multiple scope selectors', () => {
    const clause = buildScopeFilterClause({
      allowedGroups: [],
      allowedCustomProperties: { '1': ['Pedrett IT+Web AG', 'Lab'], '4': ['Server'] },
      allowedSessionIds: [],
      allowedNamePrefixes: ['PITW-'],
    });
    expect(clause).toContain("CustomProperty1 = 'Pedrett IT+Web AG' OR CustomProperty1 = 'Lab'");
    expect(clause).toContain("CustomProperty4 = 'Server'");
    expect(clause).toContain("Name LIKE 'PITW-*' OR GuestMachineName LIKE 'PITW-*'");
  });

  it('enforces AND across selectors and OR within each selector', () => {
    const scope = {
      allowedGroups: [],
      allowedCustomProperties: { '1': ['Pedrett IT+Web AG', 'Lab'], '4': ['Server'] },
      allowedSessionIds: [],
      allowedNamePrefixes: ['PITW-'],
    };

    expect(
      isSessionInScope(scope, {
        sessionId: ALLOWED_SESSION_ID,
        name: 'PITW-SRV01',
        machineName: 'SRV01',
        customProperties: ['pedrett it+web ag', '', '', 'server'],
        groupSource: {},
      }),
    ).toBe(true);

    // Wrong customer
    expect(
      isSessionInScope(scope, {
        sessionId: OTHER_SESSION_ID,
        name: 'PITW-SRV02',
        machineName: 'SRV02',
        customProperties: ['Other Customer', '', '', 'Server'],
        groupSource: {},
      }),
    ).toBe(false);

    // Right customer, wrong prefix
    expect(
      isSessionInScope(scope, {
        sessionId: OTHER_SESSION_ID,
        name: 'CUST-SRV02',
        machineName: 'SRV02',
        customProperties: ['Pedrett IT+Web AG', '', '', 'Server'],
        groupSource: {},
      }),
    ).toBe(false);
  });

  it('blocks writes to other tenants and prevents escaping scope via update_custom_properties', async () => {
    const calledMethods: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const method = String(input).split('/').pop() ?? '';
        calledMethods.push(method);
        const body = init?.body ? (JSON.parse(String(init.body)) as unknown[]) : [];
        const requestedId = body[0];

        if (method === 'GetSessionBySessionID' || method === 'GetSessionDetailsBySessionID') {
          if (requestedId === OTHER_SESSION_ID) {
            return new Response(
              JSON.stringify({
                SessionID: OTHER_SESSION_ID,
                Name: 'OTHER-PC',
                CustomPropertyValues: ['Other Customer AG', '', '', '', '', '', '', ''],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              SessionID: ALLOWED_SESSION_ID,
              Name: 'PITW-PC',
              CustomPropertyValues: ['Pedrett IT+Web AG', 'Lab', '', '', '', '', '', ''],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    const server = createServer(
      baseConfig({
        mode: 'write',
        allowedCustomProperties: { '1': ['Pedrett IT+Web AG'] },
      }),
    );

    // Cross-tenant write is denied before calling AddNoteToSession
    const denied = await invokeTool(server, 'add_session_note', {
      sessionId: OTHER_SESSION_ID,
      note: 'should not be allowed',
    });
    expect(denied.isError).toBe(true);
    expect(denied.payload.code).toBe('scope_denied');

    // In-scope write succeeds
    const allowed = await invokeTool(server, 'add_session_note', {
      sessionId: ALLOWED_SESSION_ID,
      note: 'in-scope note',
    });
    expect(allowed.isError).toBe(false);
    expect(allowed.payload.ok).toBe(true);

    // Attempting to overwrite constrained slot 1 to another company is blocked
    const escape = await invokeTool(server, 'update_custom_properties', {
      sessionId: ALLOWED_SESSION_ID,
      properties: { '1': 'Other Customer AG' },
    });
    expect(escape.isError).toBe(true);
    expect(escape.payload.code).toBe('scope_escape');

    // Updating unconstrained slot 2 succeeds
    const okProp = await invokeTool(server, 'update_custom_properties', {
      sessionId: ALLOWED_SESSION_ID,
      properties: { '2': 'Updated' },
    });
    expect(okProp.isError).toBe(false);
    expect(calledMethods).not.toContain('AddNoteToSession' + OTHER_SESSION_ID);
    expect(calledMethods.filter((m) => m === 'AddNoteToSession')).toHaveLength(1);
    expect(calledMethods.filter((m) => m === 'UpdateSessionCustomProperties')).toHaveLength(1);
  });

  it('blocks create_session outside configured scope', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const server = createServer(
      baseConfig({
        mode: 'destructive',
        enableCommands: true,
        allowedCustomProperties: { '1': ['Pedrett IT+Web AG'] },
      }),
    );

    const denied = await invokeTool(server, 'create_session', {
      sessionType: 'Support',
      name: 'Test',
      customPropertyValues: ['Other Customer'],
      confirm: true,
    });
    expect(denied.isError).toBe(true);
    expect(denied.payload.code).toBe('scope_denied');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('get_server_info command clarity and scope visibility', () => {
  it('clearly reports commandsActive=false and warning when enableCommands=true in write mode', async () => {
    const server = createServer(
      baseConfig({
        mode: 'write',
        enableCommands: true,
        allowedCustomProperties: { '1': ['Pedrett IT+Web AG'] },
      }),
    );

    const { payload, isError } = await invokeTool(server, 'get_server_info', {});
    expect(isError).toBe(false);
    expect(payload.mode).toBe('write');
    expect(payload.enableCommands).toBe(true);
    expect(payload.commandsActive).toBe(false);
    expect(String(payload.commandsStatus)).toContain('disabled');
    expect(String(payload.commandsStatus)).toContain('ignored while SCREENCONNECT_MODE=write');
    expect(payload.scopeConfigured).toBe(true);
    expect(payload.warnings).toEqual([
      expect.stringContaining('SCREENCONNECT_ENABLE_COMMANDS=true has no effect while SCREENCONNECT_MODE=write'),
    ]);
  });

  it('reports commandsActive=true only when mode=destructive and enableCommands=true', async () => {
    const server = createServer(
      baseConfig({
        mode: 'destructive',
        enableCommands: true,
        allowedSessionIds: [ALLOWED_SESSION_ID],
      }),
    );

    const { payload, isError } = await invokeTool(server, 'get_server_info', {});
    expect(isError).toBe(false);
    expect(payload.commandsActive).toBe(true);
    expect(String(payload.commandsStatus)).toContain('enabled');
    expect(payload.scopeConfigured).toBe(true);
    expect(payload.warnings).toEqual([]);
  });
});
