import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-storefronts",
  title: "Independent bookshop storefronts",
  where: "Retail · agency work",
  client: "Paper Lantern Books (fictional)",
  role: "Senior software engineer",
  year: "2020",
  summary:
    "Storefronts for a group of independent bookshops: shared code, one theme per shop, with search, checkout and click-and-collect.",
  detail:
    "Robin built checkout and stock reservations. Two customers could buy the last copy at once, so a reservation now holds a book for ten minutes and then releases it. Product pages are static and only the stock count loads on demand.",
  figures: [],
  tags: ["Next.js", "React", "GraphQL", "Payments", "Core Web Vitals"],
  sample: false,
} satisfies Project;
