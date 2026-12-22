import type { Skill } from "@/lib/schema";

export default {
  kind: "skill",
  id: "skill-platform",
  area: "Platform",
  items: [
    { name: "Vercel", level: "strong" },
    { name: "CI/CD", level: "strong" },
    { name: "Docker", level: "working" },
    { name: "AWS", level: "working" },
    { name: "Terraform", level: "learning" },
  ],
  proof: ["project-storefronts", "project-agent", "project-reporting-portal"],
  sample: false,
} satisfies Skill;
