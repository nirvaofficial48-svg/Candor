import { createMcpHandler, hostHeaderValidationResponse, localhostAllowedHostnames, originValidationResponse } from '@modelcontextprotocol/server';
import type { ConnectorContext, Tier } from '../connectors/base.js';
import { createServer } from '../server.js';

export interface HttpHandlerOptions {
  tier: Tier;
  ctx?: ConnectorContext;
  /** Host header names accepted (DNS-rebinding protection). Default: localhost names only. */
  allowedHosts?: string[];
  /** Origin hostnames accepted from browsers. Default: the same as allowedHosts. Requests without Origin pass. */
  allowedOriginHosts?: string[];
  onInternalError?: (tool: string, e: unknown) => void;
}

/**
 * A web-standard fetch handler for the MCP streamable-HTTP transport. Each request gets a fresh server built with
 * transport 'http', so local-only tools (code_verify, calibration_*) never exist on it.
 * This module does NOT listen on a port and nothing is deployed: hosting is an outward-facing step for the owner.
 */
export function createHttpHandler(o: HttpHandlerOptions): { fetch(req: Request): Promise<Response>; close(): Promise<void> } {
  const hosts = o.allowedHosts ?? localhostAllowedHostnames();
  const originHosts = o.allowedOriginHosts ?? hosts;
  const mcp = createMcpHandler(() =>
    createServer({
      transport: 'http',
      tier: o.tier,
      ...(o.ctx ? { ctx: o.ctx } : {}),
      ...(o.onInternalError ? { onInternalError: o.onInternalError } : {}),
    }),
  );
  return {
    fetch: async (req) => hostHeaderValidationResponse(req, hosts) ?? originValidationResponse(req, originHosts) ?? mcp.fetch(req),
    close: async () => {
      await mcp.close();
    },
  };
}
