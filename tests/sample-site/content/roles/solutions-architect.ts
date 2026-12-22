import type { Role } from "@/lib/schema";

export default {
  kind: "role",
  id: "role-solutions-architect",
  title: "Solutions architect",
  company: "Northwind Ferries (fictional)",
  period: { from: "2024", to: null },
  scope: "web platforms, data access and AI systems",
  proof: ["project-agent", "project-knowledge-base", "project-booking-migration"],
  sample: false,
} satisfies Role;
