import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import type { Env } from "../env.js";
import { buildContext, connectedPageURL } from "../buildContext.js";
import {
  buildToolRegistry,
  describeTools,
  invokeToolAsMcpResult,
} from "../../../src/core/toolRegistry.js";
import { snaptradeSetup } from "../../../src/core/tools/setup.js";

/**
 * POST /mcp — the OAuth-protected MCP endpoint.
 *
 * The library validates the issued bearer BEFORE we are called. If we are
 * invoked, the token is valid; `ctx.props` carries whatever was passed to
 * completeAuthorization() (currently `{ tenant: "david" }`).
 *
 * We rebuild the SnapTradeContext per request (cheap — KV binding lookup +
 * env destructuring). No auth mutex required: SnapTrade signing is stateless
 * and the userSecret is write-once-never-rotated.
 *
 * Stateless mode (sessionIdGenerator: undefined) + JSON response mode
 * (enableJsonResponse: true) means one POST = one JSON response. No SSE,
 * no per-session state. Each request is independent.
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const stCtx = buildContext(env);

    const tools = buildToolRegistry(stCtx, async (input) => {
      // On the worker, snaptrade_setup mints a Connection Portal URL with a
      // customRedirect pointing at /connected on this Worker's public host.
      // The model relays the URL to the operator (Cowork / Claude Code), who
      // opens it in a browser and finishes linking.
      return snaptradeSetup(stCtx, input, {
        customRedirect: connectedPageURL(env),
      });
    });

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    const server = new Server(
      { name: "snaptrade-mcp", version: "0.2.0" },
      { capabilities: { tools: {} } },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: describeTools(tools),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: rawArgs } = req.params;
      return invokeToolAsMcpResult(tools, name, rawArgs, stCtx.logger);
    });

    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
