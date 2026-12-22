import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-knowledge-base",
  title: "Harbour handbook assistant",
  where: "Ferry network · internal assistant",
  client: null,
  role: "Architect and builder",
  period: { from: "2025", to: "2025" },
  summary:
    "An assistant that answers crew questions from the operations handbook. Every answer links to the page it came from, and people only get answers from documents they are allowed to open.",
  detail:
    "Robin built the pipeline from document import to search and the agent on top of it. The hard part was tables: splitting them by page lost their headings, so each row now carries its own. A set of 120 real crew questions runs on every change, and a drop in correct sources blocks the release.",
  figures: [],
  tags: ["Claude", "RAG", "PostgreSQL", "pgvector", "Evals", "Access control"],
  links: [],
  sample: false,
} satisfies Project;
