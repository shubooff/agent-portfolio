import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-marketing-sites",
  title: "Festival launch sites",
  where: "Studio work · campaigns",
  client: null,
  role: "Frontend engineer",
  period: { from: "2019", to: "2019" },
  summary:
    "Launch sites for music and film festivals, built around motion: scroll-driven scenes, page transitions and a programme that editors changed in a headless CMS.",
  detail:
    "Animations ran on transform and opacity only, so they stayed smooth on older phones, and each one had a still version for people who ask for less motion. Heavy scenes loaded only when they came near the screen.",
  figures: [],
  tags: ["GSAP", "React", "Next.js", "TypeScript", "Headless CMS"],
  links: [],
  sample: false,
} satisfies Project;
