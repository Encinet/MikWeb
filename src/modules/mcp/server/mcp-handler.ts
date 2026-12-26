import 'server-only';

import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';

import { SITE_NAME, SITE_URL } from '@/shared/config/site-config';
import { routing } from '@/shared/i18n/routing';
import { isRecord } from '@/shared/lib/is-record';
import { readLimitedJson, RequestBodyLimitError } from '@/shared/server/limited-request-body';

import pkg from '../../../../package.json';
import { createPublicMcpTools } from './public-mcp-tools';

const tools = createPublicMcpTools(routing.defaultLocale);
const sdkHandler = createMcpHandler(
  () => {
    const server = new McpServer(
      { name: pkg.name, version: pkg.version, title: SITE_NAME, websiteUrl: SITE_URL },
      { openTelemetry: true },
    );
    for (const [name, { execute, ...definition }] of Object.entries(tools)) {
      server.registerTool(
        name,
        { ...definition, annotations: { readOnlyHint: true } },
        async (input, context) => {
          const text = await execute(input, context.mcpReq.signal);
          return { content: [{ type: 'text', text }] };
        },
      );
    }
    return server;
  },
  { legacy: 'stateless', maxSubscriptions: 0 },
);

let activeRequests = 0;

export async function mcpHandler(request: Request): Promise<Response> {
  if (activeRequests >= 8) {
    return Response.json({ error: 'busy' }, { status: 503, headers: { 'Retry-After': '5' } });
  }

  activeRequests++;
  try {
    if (request.method !== 'POST') return await sdkHandler.fetch(request);
    // Keep the byte limit and read deadline without the SDK reading the stream again.
    let parsedBody: unknown;
    try {
      parsedBody = await readLimitedJson(request, 16 * 1024);
    } catch (error) {
      if (error instanceof RequestBodyLimitError) {
        return Response.json({ error: 'request_body_too_large' }, { status: 413 });
      }
    }
    if (!isRecord(parsedBody)) return Response.json({ error: 'invalid_request' }, { status: 400 });
    return await sdkHandler.fetch(request, { parsedBody });
  } finally {
    activeRequests--;
  }
}
