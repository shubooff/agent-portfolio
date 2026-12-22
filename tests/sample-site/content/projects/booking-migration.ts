import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-booking-migration",
  title: "Booking site migration",
  where: "Ferry network · online booking",
  client: "Northwind Ferries (fictional)",
  role: "Staff engineer",
  period: { from: "2024", to: "2025" },
  summary:
    "Robin led the move of a booking site from a single old application to Next.js, one route at a time, while the old site kept selling tickets.",
  detail:
    "A proxy sent each route to the old or the new site, so every step could be undone in a minute. The team agreed on the API contract first and built both sides against it. Search pages moved first because they had the most traffic and no payment risk; checkout moved last.",
  figures: [],
  tags: ["Next.js", "React", "TypeScript", "OpenAPI", "Design system", "SEO"],
  links: [],
  sample: false,
} satisfies Project;
