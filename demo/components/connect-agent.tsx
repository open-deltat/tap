import { publicBaseUrl } from "@open-deltat/examples/lib/public-base-url";
import { createTask, EXAMPLE_CALENDAR } from "@/components/create/agent-message";
import { AgentMessage } from "@/components/create/agent-message-block";
import { SITE } from "@/lib/seo";

/** Where an agent connects to this site. */
export const MCP_URL = `${publicBaseUrl ?? SITE.url}/mcp`;

/** The second way to a calendar, beside the form on /new: the person's own agent, through the hosted MCP. */
export const ConnectAgent = ({ as, folded }: { as?: "h1" | "h2"; folded?: boolean }) => (
  <AgentMessage as={as} folded={folded} mcpUrl={MCP_URL} task={createTask(EXAMPLE_CALENDAR)} />
);
