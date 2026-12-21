import type { Action } from "@/lib/actions/define"
import { confirmFields } from "@/lib/mcp/confirm"

/** The action's input as MCP serves it: an argument it does not list is
 * refused, not dropped, and a tool that needs a confirm takes dry_run and
 * confirm too. runAction still parses with the action's own schema. */
export function toolInput(action: Action) {
  return action.confirm
    ? action.input.safeExtend(confirmFields).strict()
    : action.input.strict()
}
