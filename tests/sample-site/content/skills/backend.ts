import type { Skill } from "@/lib/schema";

export default {
  kind: "skill",
  id: "skill-backend",
  area: "Backend and APIs",
  items: [
    { name: "Node.js", level: "strong" },
    { name: "PostgreSQL", level: "strong" },
    { name: "REST and OpenAPI", level: "strong" },
    { name: "GraphQL", level: "working" },
    { name: "OAuth 2.0 / OIDC", level: "working" },
    { name: "Drizzle", level: "working" },
    { name: "Go", level: "learning" },
  ],
  proof: ["project-reporting-portal", "project-booking-migration", "project-storefronts"],
  sample: false,
} satisfies Skill;
