import * as z from "zod";
import { IdSchema, SampleSchema } from "./shared";

// Each id carries its kind, so a citation such as `[project-agent]` says what it points at and two
// kinds cannot collide.
export const PrincipleIdSchema = IdSchema.regex(/^principle-/);
export const SkillIdSchema = IdSchema.regex(/^skill-/);
export const ProjectIdSchema = IdSchema.regex(/^project-/);
export const RoleIdSchema = IdSchema.regex(/^role-/);
export const LabIdSchema = IdSchema.regex(/^lab-/);

const YearSchema = z.string().regex(/^\d{4}$/);

// Years as written, never a computed duration. `to` is null for something that has not ended, and
// equal to `from` for something that took one year.
export const PeriodSchema = z
  .strictObject({
    from: YearSchema,
    to: YearSchema.nullable(),
  })
  .refine((period) => period.to === null || period.to >= period.from, {
    path: ["to"],
    message: "the last year is before the first",
  });

export const PrincipleSchema = z.strictObject({
  id: PrincipleIdSchema,
  text: z.string().min(1).max(140),
});

export const ContactBlockSchema = z.strictObject({
  id: z.literal("contact"),
  // Null: the contact card shows no address, only the form.
  email: z.email().max(160).nullable(),
  availability: z.string().min(1).max(160),
});

export const AboutSchema = z.strictObject({
  kind: z.literal("about"),
  id: z.literal("about"),
  story: z.string().min(1).max(600),
  principles: z.array(PrincipleSchema).min(1).max(5),
  now: z.string().min(1).max(140),
  contact: ContactBlockSchema,
  sample: SampleSchema,
});

export const SkillLevelSchema = z.enum(["expert", "strong", "working", "learning"]);

export const SkillItemSchema = z.strictObject({
  name: z.string().min(1).max(40),
  level: SkillLevelSchema,
});

export const SkillSchema = z.strictObject({
  kind: z.literal("skill"),
  id: SkillIdSchema,
  area: z.string().min(1).max(40),
  items: z.array(SkillItemSchema).min(1).max(8),
  proof: z.array(ProjectIdSchema).max(4),
  sample: SampleSchema,
});

// A string, not a number: a figure is shown only in the words the content states it in.
export const ProjectFigureSchema = z.strictObject({
  value: z.string().min(1).max(12),
  label: z.string().min(1).max(40),
});

// An address a visitor can open from an answer.
const WebUrlSchema = z.url({ protocol: /^https?$/ });

// A website, a repository or an article. The visitor reads the label.
export const ProjectLinkSchema = z.strictObject({
  label: z.string().min(1).max(24),
  href: WebUrlSchema,
});

export const ProjectSchema = z.strictObject({
  kind: z.literal("project"),
  id: ProjectIdSchema,
  title: z.string().min(1).max(60),
  where: z.string().min(1).max(80),
  // Null unless the client may be named in public.
  client: z.string().min(1).max(60).nullable(),
  role: z.string().min(1).max(60),
  period: PeriodSchema,
  summary: z.string().min(1).max(280),
  detail: z.string().min(1).max(400),
  figures: z.array(ProjectFigureSchema).max(3),
  tags: z.array(z.string().min(1).max(24)).max(8),
  links: z
    .array(ProjectLinkSchema)
    .max(3)
    .refine((links) => new Set(links.map((link) => link.href)).size === links.length, {
      message: "an address is listed twice",
    }),
  sample: SampleSchema,
});

export const RoleSchema = z.strictObject({
  kind: z.literal("role"),
  id: RoleIdSchema,
  title: z.string().min(1).max(60),
  // Null for a role that spans several companies, or a company that may not be named.
  company: z.string().min(1).max(60).nullable(),
  period: PeriodSchema,
  scope: z.string().min(1).max(80),
  proof: z.array(ProjectIdSchema).max(4),
  sample: SampleSchema,
});

export const LabStatusSchema = z.enum(["idea", "building", "shipped"]);

export const LabSchema = z.strictObject({
  kind: z.literal("lab"),
  id: LabIdSchema,
  title: z.string().min(1).max(60),
  summary: z.string().min(1).max(280),
  status: LabStatusSchema,
  href: WebUrlSchema.nullable(),
  sample: SampleSchema,
});

export const ContentItemSchema = z.discriminatedUnion("kind", [
  AboutSchema,
  SkillSchema,
  ProjectSchema,
  RoleSchema,
  LabSchema,
]);

export type Principle = z.infer<typeof PrincipleSchema>;
export type ContactBlock = z.infer<typeof ContactBlockSchema>;
export type About = z.infer<typeof AboutSchema>;
export type Skill = z.infer<typeof SkillSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type Period = z.infer<typeof PeriodSchema>;
export type Role = z.infer<typeof RoleSchema>;
export type Lab = z.infer<typeof LabSchema>;
export type ContentItem = z.infer<typeof ContentItemSchema>;
