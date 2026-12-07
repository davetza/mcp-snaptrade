import type { Logger } from "../../src/core/log.js";

/** Workers logger writes to console; picked up by `wrangler tail`. */
export const consoleLogger: Logger = {
  info: (m) => console.log(`[snaptrade-mcp info] ${m}`),
  warn: (m) => console.warn(`[snaptrade-mcp warn] ${m}`),
  error: (m) => console.error(`[snaptrade-mcp error] ${m}`),
};
