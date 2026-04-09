import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Set up env before any app imports so db.ts picks up a temp data dir.
const tmpDataDir = mkdtempSync(join(tmpdir(), 'floom-mcp-test-'));
process.env.DATA_DIR = tmpDataDir;
process.env.AUTH_PASSWORD = 'test-mcp-password';

// Mock docker services -- we don't want real Docker calls in unit tests.
vi.mock('../src/services/docker.js', () => ({
  buildAppImage: vi.fn().mockResolvedValue({ tag: 'floom-app-test:latest', logs: '' }),
  removeAppImage: vi.fn().mockResolvedValue(undefined),
  imageTag: (id: string) => `floom-app-${id}:latest`,
  BUILD_TIMEOUT: 600_000,
  RUNNER_TIMEOUT: 300_000,
  RUNNER_MEMORY: '512m',
  RUNNER_CPUS: 1,
  RUNNER_NETWORK: 'bridge',
}));

vi.mock('../src/services/runner.js', () => ({
  dispatchRun: vi.fn(),
  getRun: vi.fn().mockReturnValue({
    id: 'run_test123',
    app_id: 'app_test123',
    action: 'run',
    inputs: '{}',
    outputs: '{"result": "ok"}',
    logs: '',
    status: 'success',
    error: null,
    error_type: null,
    duration_ms: 100,
    started_at: '2024-01-01T00:00:00',
    finished_at: '2024-01-01T00:00:01',
  }),
  updateRun: vi.fn(),
}));

// Import after env + mocks are in place.
const { db } = await import('../src/db.js');

// Manually test the MCP server tool registration by importing the module
// and inspecting the created server. Since createMcpServer is not exported,
// we test via the route handlers indirectly, and also directly verify the
// underlying McpServer construction.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

describe('MCP tool registration', () => {
  let server: McpServer;

  beforeAll(async () => {
    // We replicate the server factory logic minimally to test tool registration.
    // The actual createMcpServer is module-private, so we import and test
    // the route module instead.
    const mcpModule = await import('../src/routes/mcp.js');
    // The mcpRouter is a Hono app. To test tool registration, we need to
    // verify the tools exist by making a proper MCP request.
    // Instead, we test indirectly by checking the module loaded without errors.
    expect(mcpModule.mcpRouter).toBeDefined();
  });

  it('mcp route module exports mcpRouter', async () => {
    const { mcpRouter } = await import('../src/routes/mcp.js');
    expect(mcpRouter).toBeDefined();
    expect(typeof mcpRouter.fetch).toBe('function');
  });
});

describe('MCP endpoint integration', () => {
  it('POST /mcp with tools/list returns all 5 tools', async () => {
    const { mcpRouter } = await import('../src/routes/mcp.js');

    // First, send an initialize request (required by MCP protocol before tools/list)
    const initReq = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      }),
    });

    const initRes = await mcpRouter.fetch(initReq);
    expect(initRes.status).toBe(200);
    const initBody = await initRes.json() as Record<string, unknown>;
    expect(initBody).toHaveProperty('result');

    // Now send tools/list (stateless mode, no session ID needed)
    const listReq = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });

    const listRes = await mcpRouter.fetch(listReq);
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as { result?: { tools?: Array<{ name: string }> } };
    expect(listBody.result).toBeDefined();
    expect(listBody.result!.tools).toBeDefined();

    const toolNames = listBody.result!.tools!.map((t) => t.name).sort();
    expect(toolNames).toEqual([
      'floom_deploy',
      'floom_get',
      'floom_list',
      'floom_run',
      'floom_update',
    ]);
  });

  it('floom_list returns an array', async () => {
    const { mcpRouter } = await import('../src/routes/mcp.js');

    // Initialize first
    const initReq = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      }),
    });
    await mcpRouter.fetch(initReq);

    // Call floom_list
    const req = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'floom_list',
          arguments: {},
        },
      }),
    });

    const res = await mcpRouter.fetch(req);
    expect(res.status).toBe(200);
    const body = await res.json() as {
      result?: { content?: Array<{ type: string; text: string }> };
    };
    expect(body.result).toBeDefined();
    expect(body.result!.content).toBeDefined();
    expect(body.result!.content!.length).toBeGreaterThan(0);

    const apps = JSON.parse(body.result!.content![0].text);
    expect(Array.isArray(apps)).toBe(true);
  });

  it('floom_get with invalid ID returns error', async () => {
    const { mcpRouter } = await import('../src/routes/mcp.js');

    // Initialize
    const initReq = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      }),
    });
    await mcpRouter.fetch(initReq);

    // Call floom_get with a nonexistent ID
    const req = new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'floom_get',
          arguments: { appId: 'app_nonexistent' },
        },
      }),
    });

    const res = await mcpRouter.fetch(req);
    expect(res.status).toBe(200); // JSON-RPC always returns 200
    const body = await res.json() as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    expect(body.result).toBeDefined();
    expect(body.result!.isError).toBe(true);
    expect(body.result!.content![0].text).toContain('not found');
  });
});
