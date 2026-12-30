import { ChevronDown } from "lucide-react";
import { CodeBlock } from "@/components/tools/code-block";
import { agentMessage, type AgentTask } from "./agent-message";

/** Everything an agent needs for the task, as one message with one button to copy it. */
export function AgentMessage({
  mcpUrl,
  task,
  title = "Have your agent create a calendar",
  folded = false,
  as: Heading = "h2",
}: {
  mcpUrl: string;
  task: AgentTask;
  title?: string;
  folded?: boolean;
  as?: "h1" | "h2";
}) {
  const message = (
    <div className="px-5 pb-5 sm:px-6 sm:pb-6">
      <CodeBlock code={agentMessage(mcpUrl, task)} label="Paste this into your agent" event="agent-message-copy" />
      <p className="mt-3 text-[13px] leading-relaxed text-dt-ink-3">
        In Claude Desktop and claude.ai, first add {mcpUrl} under{" "}
        <a href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-dt-ink">
          Customize, Connectors
        </a>
        .
      </p>
    </div>
  );
  if (!folded) {
    return (
      <section className="rounded-3xl border border-dt-line bg-dt-surface shadow-dt-surface">
        <Heading className="px-5 pt-5 pb-4 text-[1.0625rem] font-semibold tracking-[-0.01em] text-balance text-dt-ink sm:px-6 sm:pt-6">{title}</Heading>
        {message}
      </section>
    );
  }
  return (
    <details className="group rounded-3xl border border-dt-line bg-dt-surface">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-3xl px-5 py-3 outline-none focus-visible:ring-[3px] focus-visible:ring-dt-ink/20 sm:px-6 [&::-webkit-details-marker]:hidden">
        <Heading className="text-[15px] font-medium text-dt-ink">{title}</Heading>
        <ChevronDown className="size-4 shrink-0 text-dt-ink-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      {message}
    </details>
  );
}
