import type { Lab } from "@/lib/schema";

export default {
  kind: "lab",
  id: "lab-reading-agent",
  title: "Reading agent",
  summary:
    "An agent that keeps notes on books and papers, links each note to the passage it came from, and asks a question about an old one every morning.",
  status: "building",
  href: null,
  sample: false,
} satisfies Lab;
