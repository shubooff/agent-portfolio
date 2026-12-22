# Robin Vale

> Staff engineer (and a fictional one). Builds web platforms and AI agents end to end, from the interface to the data behind it.

**Staff engineer** · Remote · Europe

Ask the agent on this page, agent://robin-vale:

- What kind of work has Robin done?
- What is Robin building right now?
- What is Robin's story?
- What is Robin learning?
- How do I contact Robin?
- What has Robin built with AI?
- How does this agent work?
- Which tech does Robin know best?
- How does Robin approach a project?

## About

Robin Vale is a fictional engineer who shows how this template reads with real content. In this story, Robin started in 2016 building booking tools for a small ferry company, moved on to design systems and customer portals, and now works as a staff engineer on systems where people and AI agents share the same data. Robin likes to start from the question a user asks and work back to the data that answers it.

Principles:

- [principle-accessible] If the keyboard cannot do it, it is not finished.
- [principle-contract] Agree on the shape of the data before drawing the screen.
- [principle-sources] An answer without a source is a guess.
- [principle-automate] Write the checklist first, then turn it into a script.
- [principle-measure] Measure first, change one thing, then measure again.

Now: Job: staff engineer at a (fictional) ferry network · Personal: a trail planner and a reading agent

Availability: Write through the form or by email

## Skills

### AI systems [skill-ai-systems]

| Skill | Level |
| --- | --- |
| Agent design | strong |
| MCP servers | strong |
| Claude API | strong |
| Retrieval and vector search | strong |
| Evals | strong |
| Fine-tuning | learning |

Proof: project-agent, project-knowledge-base

### Architecture [skill-architecture]

| Skill | Level |
| --- | --- |
| Frontend architecture | expert |
| Step-by-step migrations | strong |
| API and schema design | strong |
| System design | strong |
| AI architecture | working |
| Event-driven systems | learning |

Proof: project-booking-migration, project-agent, project-knowledge-base

### Backend and APIs [skill-backend]

| Skill | Level |
| --- | --- |
| Node.js | strong |
| PostgreSQL | strong |
| REST and OpenAPI | strong |
| GraphQL | working |
| OAuth 2.0 / OIDC | working |
| Drizzle | working |
| Go | learning |

Proof: project-reporting-portal, project-booking-migration, project-storefronts

### Frontend [skill-frontend]

| Skill | Level |
| --- | --- |
| React | expert |
| TypeScript | expert |
| Next.js | expert |
| Accessibility (WCAG 2.2 AA) | strong |
| Design systems | strong |
| Tailwind CSS | strong |
| Animation | strong |

Proof: project-storefronts, project-marketing-sites, project-component-libraries, project-agent

### Platform [skill-platform]

| Skill | Level |
| --- | --- |
| Vercel | strong |
| CI/CD | strong |
| Docker | working |
| AWS | working |
| Terraform | learning |

Proof: project-storefronts, project-agent, project-reporting-portal

## Projects

### agent://robin-vale [project-agent]

Personal project · AI portfolio · Architect and builder · 2026–now

This site: an agent that answers questions about Robin from a folder of content files, shows every step of its run as it happens, and serves the same tools to other agents as a remote MCP server.

Next.js on Vercel with the AI SDK and Claude. A gate screens each question, every answer is checked against what the tools returned, runs are recorded and replayed with the same events as live ones, and a contact message is sent only after the visitor approves the draft.

### Harbour handbook assistant [project-knowledge-base]

Ferry network · internal assistant · Architect and builder · 2025

An assistant that answers crew questions from the operations handbook. Every answer links to the page it came from, and people only get answers from documents they are allowed to open.

Robin built the pipeline from document import to search and the agent on top of it. The hard part was tables: splitting them by page lost their headings, so each row now carries its own. A set of 120 real crew questions runs on every change, and a drop in correct sources blocks the release.

### Booking site migration [project-booking-migration]

Ferry network · online booking · Staff engineer · 2024–2025

Robin led the move of a booking site from a single old application to Next.js, one route at a time, while the old site kept selling tickets.

A proxy sent each route to the old or the new site, so every step could be undone in a minute. The team agreed on the API contract first and built both sides against it. Search pages moved first because they had the most traffic and no payment risk; checkout moved last.

### Energy reporting portal [project-reporting-portal]

Freelance · customer portal · Full-stack engineer · 2022

A portal where building managers see their energy use, and each customer sees only their own buildings. Robin designed and built it alone, from the database to the deployment.

Access rules live in the database as row-level security, so a mistake in a page cannot show another customer's data. Reports are computed overnight and stored, because live queries over two years of meter readings were too slow.

### Tidewater design system [project-component-libraries]

Product company · design systems · Senior software engineer · 2021

A component library shared by four product teams, with design tokens for two brands, so new screens started from accessible parts instead of copies.

Each component has a documented keyboard behaviour and an automated accessibility check. Robin released the library as versioned packages with codemods for breaking changes, because teams upgraded at different speeds.

Links: [Documentation](https://example.com/tidewater)

### Independent bookshop storefronts [project-storefronts]

Retail · agency work · Senior software engineer · 2020

Storefronts for a group of independent bookshops: shared code, one theme per shop, with search, checkout and click-and-collect.

Robin built checkout and stock reservations. Two customers could buy the last copy at once, so a reservation now holds a book for ten minutes and then releases it. Product pages are static and only the stock count loads on demand.

Links: [Website](https://example.com/paper-lantern)

### Festival launch sites [project-marketing-sites]

Studio work · campaigns · Frontend engineer · 2019

Launch sites for music and film festivals, built around motion: scroll-driven scenes, page transitions and a programme that editors changed in a headless CMS.

Animations ran on transform and opacity only, so they stayed smooth on older phones, and each one had a still version for people who ask for less motion. Heavy scenes loaded only when they came near the screen.

## Roles

| Role | Company | Years | Scope | Proof |
| --- | --- | --- | --- | --- |
| AI engineer [role-ai-engineer] |  | 2025–now | agents, retrieval, evals and MCP servers | project-agent, project-knowledge-base |
| Solutions architect [role-solutions-architect] | Northwind Ferries (fictional) | 2024–now | web platforms, data access and AI systems | project-agent, project-knowledge-base, project-booking-migration |
| Full-stack engineer [role-full-stack] |  | 2016–now | React, Next.js, Node.js and PostgreSQL, storefronts to portals | project-storefronts, project-booking-migration, project-reporting-portal, project-component-libraries |

## Lab

- [lab-reading-agent] Reading agent · building · An agent that keeps notes on books and papers, links each note to the passage it came from, and asks a question about an old one every morning.
- [lab-trail-planner] Trail planner · building · A route planner for day hikes that works offline: maps are packed per region, and the plan says when the last bus back leaves. · https://example.com/trail-planner
