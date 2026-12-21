import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"

import { runAction } from "@/lib/actions/define"
import { actions } from "@/lib/actions/registry"
import packageJson from "@/package.json"

export const instructions =
  "WinLab Viewer, where NYCU Wireless Internet Lab members read PDF, Word and PowerPoint documents together, mark them and leave sticky-note comments. Every tool acts as the signed-in member, with exactly the permissions the web app gives them. Start with whoami."

// A fresh server per request, built from the action registry, so there is
// no hand-kept tool list to drift away from the pages. Serves both the
// 2026-07-28 protocol and 2025-era clients.
export const mcpHandler = createMcpHandler(({ authInfo }) => {
  const userId = authInfo?.extra?.userId
  const server = new McpServer(
    // SemVer, from package.json: raise it when the tools change.
    { name: "winlab-viewer", version: packageJson.version },
    { instructions }
  )
  for (const action of actions) {
    if (action.mcpExcludedBecause) continue
    server.registerTool(
      action.name,
      {
        title: action.title,
        description: action.description,
        inputSchema: action.input,
        // All three, always: a client that finds a hint missing assumes the
        // worst (every tool writes and destroys) and asks every time.
        annotations: {
          title: action.title,
          readOnlyHint: action.kind === "query",
          destructiveHint: action.destructive === true,
        },
      },
      async (input) => {
        if (typeof userId !== "string") throw new Error("not signed in")
        const result = await runAction(
          action,
          { userId, via: "mcp" },
          input ?? {}
        )
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result as Record<string, unknown>,
        }
      }
    )
  }
  return server
})
