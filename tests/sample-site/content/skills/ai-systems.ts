import type { Skill } from "@/lib/schema";

export default {
  kind: "skill",
  id: "skill-ai-systems",
  area: "AI systems",
  items: [
    { name: "Agent design", level: "strong" },
    { name: "MCP servers", level: "strong" },
    { name: "Claude API", level: "strong" },
    { name: "Retrieval and vector search", level: "strong" },
    { name: "Evals", level: "strong" },
    { name: "Fine-tuning", level: "learning" },
  ],
  proof: ["project-agent", "project-knowledge-base"],
  sample: false,
} satisfies Skill;
