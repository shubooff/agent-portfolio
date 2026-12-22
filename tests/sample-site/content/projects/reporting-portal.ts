import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-reporting-portal",
  title: "Energy reporting portal",
  where: "Freelance · customer portal",
  client: null,
  role: "Full-stack engineer",
  period: { from: "2022", to: "2022" },
  summary:
    "A portal where building managers see their energy use, and each customer sees only their own buildings. Robin designed and built it alone, from the database to the deployment.",
  detail:
    "Access rules live in the database as row-level security, so a mistake in a page cannot show another customer's data. Reports are computed overnight and stored, because live queries over two years of meter readings were too slow.",
  figures: [],
  tags: ["Next.js", "PostgreSQL", "Drizzle", "Auth.js", "TypeScript"],
  links: [],
  sample: false,
} satisfies Project;
