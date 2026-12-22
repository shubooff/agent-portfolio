import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-agent",
  title: "agent://robin-vale",
  where: "Personal project · AI portfolio",
  client: null,
  role: "Architect and builder",
  period: { from: "2026", to: null },
  summary:
    "This site: an agent that answers questions about Robin from a folder of content files, shows every step of its run as it happens, and serves the same tools to other agents as a remote MCP server.",
  detail:
    "Next.js on Vercel with the AI SDK and Claude. A gate screens each question, every answer is checked against what the tools returned, runs are recorded and replayed with the same events as live ones, and a contact message is sent only after the visitor approves the draft.",
  figures: [],
  tags: ["Next.js", "AI SDK", "Claude", "MCP", "TypeScript", "Zod"],
  links: [],
  sample: false,
} satisfies Project;
