import type { Skill } from "@/lib/schema";

export default {
  kind: "skill",
  id: "skill-frontend",
  area: "Frontend",
  items: [
    { name: "React", level: "expert" },
    { name: "TypeScript", level: "expert" },
    { name: "Next.js", level: "expert" },
    { name: "Accessibility (WCAG 2.2 AA)", level: "strong" },
    { name: "Design systems", level: "strong" },
    { name: "Tailwind CSS", level: "strong" },
    { name: "Animation", level: "strong" },
  ],
  proof: [
    "project-storefronts",
    "project-marketing-sites",
    "project-component-libraries",
    "project-agent",
  ],
  sample: false,
} satisfies Skill;
