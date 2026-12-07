import { spawn } from "node:child_process";
import { platform } from "node:os";

import type { SnapTradeContext } from "../core/context.js";
import { snaptradeSetup } from "../core/tools/setup.js";

/**
 * Local stdio setup flow.
 *
 *   1. Call snaptradeSetup (idempotent: registers user only if not already in
 *      the Keychain, then mints a fresh Connection Portal URL).
 *   2. Open the Portal URL in the operator's default browser (via `open` on
 *      macOS / `xdg-open` on Linux / `start` on Windows).
 *   3. Print the URL on stderr too, in case the browser open fails.
 *   4. Block — the operator finishes linking in the browser; when they're
 *      done, they Ctrl-C back to the terminal. The Worker / next MCP call
 *      will pick up the broker connection automatically.
 *
 * `customRedirect` is intentionally NOT supplied for the local flow; SnapTrade
 * falls back to its own confirmation page.
 */
export async function runSetupFlow(
  ctx: SnapTradeContext,
  options: { reconnectConnectionId?: string } = {},
): Promise<{ portal_url: string; already_registered: boolean; user_id: string }> {
  const result = await snaptradeSetup(
    ctx,
    { reconnect_connection_id: options.reconnectConnectionId },
    {}, // no customRedirect on local
  );

  openInBrowser(result.portal_url);

  process.stderr.write(
    `\n` +
      `SnapTrade Connection Portal\n` +
      `---------------------------\n` +
      `Open in browser: ${result.portal_url}\n` +
      `(URL expires in 5 minutes.)\n\n` +
      (result.already_registered
        ? `User ${result.user_id} was already registered; this is a fresh Portal URL only.\n`
        : `Registered new SnapTrade user: ${result.user_id}\n`) +
      `\n` +
      `After you finish linking your broker in your browser,\n` +
      `the next MCP tool call will see the connection.\n\n`,
  );

  return {
    portal_url: result.portal_url,
    already_registered: result.already_registered,
    user_id: result.user_id,
  };
}

/**
 * Best-effort browser-open. The OS-specific command is invoked via `spawn`
 * (not `exec`) with the URL as a single argument — no shell interpolation,
 * no injection surface.
 */
function openInBrowser(url: string): void {
  const os = platform();
  let cmd: string;
  let args: string[];
  if (os === "darwin") {
    cmd = "open";
    args = [url];
  } else if (os === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch (err) {
    process.stderr.write(
      `(could not auto-open browser via ${cmd}: ${err instanceof Error ? err.message : String(err)})\n`,
    );
  }
}
