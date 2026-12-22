# Make it yours

Plan for about an hour, most of it spent writing about your own work.

## 1. The person

Open [`agent.config.ts`](../agent.config.ts) and edit `person`:

```ts
const person = {
  name: "Robin Vale",
  firstName: "Robin",
  pronouns: { subject: "they", object: "them", possessive: "their" },
  role: "Staff engineer",
};
```

The page, the agent's instructions and the topic filter all read these values. Then update `identity` below it (summary, location, `uri`), `links`, `repository` and `mcp.name`.

The first thing visitors read is `ui.welcome.cards` in the same file: three short cards about your experience and what you are open to. Rewrite them too.

Set `repository.visibility` to `"private"` to hide the version and every link to the source.

## 2. The content

Each file in [`content/`](../content) exports one object: `about.ts`, and one file per project, skill area, role and side project. TypeScript shows the allowed fields, and the build stops with the file and field name when something is wrong.

- An `id` starts with its kind, such as `project-booking-migration`. The agent cites ids, so keep them stable.
- `proof` lists the project ids that back up a role or a skill.
- `period` holds the first and the last year of a project or a role. Use the same year twice for work that took one year, and `to: null` for work that goes on.
- `links` on a project takes up to three addresses, such as the live site or the repository: `{ label: "Website", href: "https://…" }`. Answers and `/resume` show them. Leave it as `[]` when there is nothing public to open.
- `company` on a role names the employer. It is public, so leave it as `null` when the company may not be named, or when the role spans several.
- Mark unfinished text with `sample: true`. The page labels it, and `pnpm check:content` fails until none is left.
- Leave `client` as `null` unless you may name the client.
- `contact.email` in `about.ts` is public. The contact form shows it, so visitors can reach you even before you set up email sending. Set it to `null` to hide it.

Write facts, reasons and results. The agent can only be as interesting as the text it reads.

## 3. The questions

`featuredQueries` in `agent.config.ts` holds the suggested questions. `ui.ask.chips` lists the ones shown under the ask box, and `followUps` the ones offered after an answer.

The `mcp-skills` question asks for one skill area by name. Set `area` to one of yours.

## 4. Record your answers

The suggested questions play recorded runs from [`traces/`](../traces). Robin's recordings no longer match once the content is yours, and the build stops until you replace them, so that nobody publishes answers about Robin under their own name.

Recording needs a [Claude API key](https://platform.claude.com) and costs a few cents:

```sh
cp .env.example .env.local   # then set LIVE_AGENT=on and ANTHROPIC_API_KEY
pnpm dev
pnpm trace:record --all      # in a second terminal
```

Read the answers in `traces/` before you publish them.

A run whose citations do not check out is not saved: record that question again with `pnpm trace:record <id>`. The local server allows 10 questions in 10 minutes, so wait before a second `--all`, or restart `pnpm dev`.

### Without an API key

Delete the files in `traces/`. The site then offers only what works: the tool cards open the matching part of `/resume`, and the page leaves out every question without a recording. The contact form, the MCP server and `/llms.txt` work as usual.

The `try` card in `ui.welcome.cards` names a question, so remove that card too. Visitors cannot watch the agent answer until you record a run, so this suits a first version rather than a finished site.

## 5. The look

Colors, type and motion are tokens in [`src/app/tokens.css`](../src/app/tokens.css) and [`src/lib/motion/tokens.ts`](../src/lib/motion/tokens.ts). The logo is one SVG path in [`src/lib/mark.ts`](../src/lib/mark.ts) and [`Mark.tsx`](../src/components/shell/Mark.tsx).

A first visit starts with an intro of about one second, which any key, click or scroll skips. To open the page at once, with the welcome cards beside it, set `features.intro` to `false` in `agent.config.ts`. Clicking the name in the top bar still plays it.

## 6. Check and deploy

```sh
pnpm format
pnpm check
pnpm check:content
pnpm build
```

`pnpm format` comes first because `pnpm check` fails on a file that is not formatted.

The tests do not read your content. They run against their own copy of the sample site in [`tests/sample-site/`](../tests/sample-site), so they keep passing after you change the person, the content and the recordings. When you change the shape of `agent.config.ts`, change that copy too.
