import type { Skill } from "@/lib/schema";

export default {
  kind: "skill",
  id: "skill-architecture",
  area: "Architecture",
  items: [
    { name: "Frontend architecture", level: "expert" },
    { name: "Step-by-step migrations", level: "strong" },
    { name: "API and schema design", level: "strong" },
    { name: "System design", level: "strong" },
    { name: "AI architecture", level: "working" },
    { name: "Event-driven systems", level: "learning" },
  ],
  proof: ["project-booking-migration", "project-agent", "project-knowledge-base"],
  sample: false,
} satisfies Skill;
