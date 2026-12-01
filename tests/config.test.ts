import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_EXTENSION_ID, loadConfigFromEnv } from '../src/config.js';

const baseEnv = {
  SCREENCONNECT_BASE_URL: 'https://control.example.com',
  SCREENCONNECT_API_SECRET: 'secret-value',
};

afterEach(() => {
  // nothing shared
});

describe('loadConfigFromEnv', () => {
  it('loads defaults in read mode', () => {
    const cfg = loadConfigFromEnv({ ...baseEnv });
    expect(cfg.mode).toBe('read');
    expect(cfg.enableCommands).toBe(false);
    expect(cfg.extensionId).toBe(DEFAULT_EXTENSION_ID);
    expect(cfg.transport).toBe('stdio');
    expect(cfg.baseUrl).toBe('https://control.example.com');
  });

  it('rejects destructive mode without enableCommands', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_MODE: 'destructive',
      }),
    ).toThrow(/SCREENCONNECT_ENABLE_COMMANDS=true/);
  });

  it('parses allowed groups', () => {
    const cfg = loadConfigFromEnv({
      ...baseEnv,
      SCREENCONNECT_ALLOWED_GROUPS: 'All Machines/Contoso, Fabrikam',
    });
    expect(cfg.allowedGroups).toEqual(['All Machines/Contoso', 'Fabrikam']);
  });

  it('requires bearer token of at least 32 chars for http transport', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        MCP_TRANSPORT: 'http',
      }),
    ).toThrow(/MCP_HTTP_BEARER_TOKEN/);

    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        MCP_TRANSPORT: 'http',
        MCP_HTTP_BEARER_TOKEN: 'short-token',
      }),
    ).toThrow(/at least 32 characters/);

    const cfg = loadConfigFromEnv({
      ...baseEnv,
      MCP_TRANSPORT: 'http',
      MCP_HTTP_BEARER_TOKEN: 'x'.repeat(32),
    });
    expect(cfg.transport).toBe('http');
    expect(cfg.httpBearerToken).toBe('x'.repeat(32));
  });

  it('caps SCREENCONNECT_MAX_RESPONSE_BYTES at 50 MiB with 10 MiB default', () => {
    const defaults = loadConfigFromEnv({ ...baseEnv });
    expect(defaults.maxResponseBytes).toBe(10_485_760);

    const capped = loadConfigFromEnv({
      ...baseEnv,
      SCREENCONNECT_MAX_RESPONSE_BYTES: '999999999',
    });
    expect(capped.maxResponseBytes).toBe(52_428_800);
  });

  it('rejects embedded credentials in base URL', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_BASE_URL: 'https://user:pass@control.example.com',
      }),
    ).toThrow(/credentials/);
  });

  it('rejects http base URLs', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_BASE_URL: 'http://control.example.com',
      }),
    ).toThrow(/https/);
  });

  it('requires a scope allowlist for write and destructive modes unless explicitly opted out', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_MODE: 'write',
      }),
    ).toThrow(/requires a session scope allowlist/);

    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_MODE: 'destructive',
        SCREENCONNECT_ENABLE_COMMANDS: 'true',
      }),
    ).toThrow(/requires a session scope allowlist/);

    const scopedWrite = loadConfigFromEnv({
      ...baseEnv,
      SCREENCONNECT_MODE: 'write',
      SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES: '1=Meier & Partner,1=Acme, Inc.,4=Server',
    });
    expect(scopedWrite.allowedCustomProperties).toEqual({
      '1': ['Meier & Partner', 'Acme, Inc.'],
      '4': ['Server'],
    });

    const unscopedOptIn = loadConfigFromEnv({
      ...baseEnv,
      SCREENCONNECT_MODE: 'write',
      SCREENCONNECT_ALLOW_UNSCOPED_MUTATIONS: 'true',
    });
    expect(unscopedOptIn.allowUnscopedMutations).toBe(true);
  });

  it('validates custom property and session ID allowlist formats', () => {
    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES: '9=BadSlot',
      }),
    ).toThrow(/Invalid SCREENCONNECT_ALLOWED_CUSTOM_PROPERTIES/);

    expect(() =>
      loadConfigFromEnv({
        ...baseEnv,
        SCREENCONNECT_ALLOWED_SESSION_IDS: 'not-a-guid',
      }),
    ).toThrow(/Invalid SCREENCONNECT_ALLOWED_SESSION_IDS/);

    const cfg = loadConfigFromEnv({
      ...baseEnv,
      SCREENCONNECT_MODE: 'destructive',
      SCREENCONNECT_ENABLE_COMMANDS: 'true',
      SCREENCONNECT_ALLOWED_SESSION_IDS: '11111111-1111-4111-8111-111111111111',
      SCREENCONNECT_ALLOWED_NAME_PREFIXES: 'PITW-,LAB-',
    });
    expect(cfg.allowedSessionIds).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(cfg.allowedNamePrefixes).toEqual(['PITW-', 'LAB-']);
  });
});

