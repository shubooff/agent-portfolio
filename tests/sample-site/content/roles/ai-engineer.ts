import type { Role } from "@/lib/schema";

export default {
  kind: "role",
  id: "role-ai-engineer",
  title: "AI engineer",
  company: null,
  period: { from: "2025", to: null },
  scope: "agents, retrieval, evals and MCP servers",
  proof: ["project-agent", "project-knowledge-base"],
  sample: false,
} satisfies Role;
