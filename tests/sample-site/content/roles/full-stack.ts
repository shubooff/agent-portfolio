import type { Role } from "@/lib/schema";

export default {
  kind: "role",
  id: "role-full-stack",
  title: "Full-stack engineer",
  company: null,
  period: { from: "2016", to: null },
  scope: "React, Next.js, Node.js and PostgreSQL, storefronts to portals",
  proof: [
    "project-storefronts",
    "project-booking-migration",
    "project-reporting-portal",
    "project-component-libraries",
  ],
  sample: false,
} satisfies Role;
