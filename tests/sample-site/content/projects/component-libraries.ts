import type { Project } from "@/lib/schema";

export default {
  kind: "project",
  id: "project-component-libraries",
  title: "Tidewater design system",
  where: "Product company · design systems",
  client: null,
  role: "Senior software engineer",
  period: { from: "2021", to: "2021" },
  summary:
    "A component library shared by four product teams, with design tokens for two brands, so new screens started from accessible parts instead of copies.",
  detail:
    "Each component has a documented keyboard behaviour and an automated accessibility check. Robin released the library as versioned packages with codemods for breaking changes, because teams upgraded at different speeds.",
  figures: [],
  tags: ["React", "TypeScript", "Storybook", "Design tokens", "Accessibility", "npm"],
  links: [{ label: "Documentation", href: "https://example.com/tidewater" }],
  sample: false,
} satisfies Project;
