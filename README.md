# Agent Portfolio

A portfolio that is a working AI agent. Visitors ask a question about you and watch the agent plan, call tools and answer from your own content, naming the items it used. Built with Next.js, the AI SDK and Claude.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fshubooff%2Fagent-portfolio&project-name=agent-portfolio&repository-name=agent-portfolio&demo-title=Agent%20Portfolio&demo-description=A%20portfolio%20that%20is%20a%20working%20AI%20agent%2C%20built%20with%20Next.js%2C%20the%20AI%20SDK%20and%20Claude.&demo-url=https%3A%2F%2Fagent-portfolio-delta.vercel.app&demo-image=https%3A%2F%2Fraw.githubusercontent.com%2Fshubooff%2Fagent-portfolio%2Fmain%2Fdocs%2Fpreview.png)

**[Open the live demo](https://agent-portfolio-delta.vercel.app)**

![A recorded run, sped up: the question passes the gate, the agent calls two tools, and the answer opens with its sources](docs/demo.gif)

A new deployment works without an API key, because the demo's answers are recorded. You need a [Claude API key](https://platform.claude.com) to record answers about yourself, which costs a few cents, and to let visitors ask their own questions.

## Features

- **An agent you can watch.** Every step on screen comes from a real event: the input gate, the loop, each tool call on a timeline, the tokens used.
- **Answers with sources.** The agent reads only your content files and names the items it used. A check confirms that those items exist and came from its tools. It does not prove every sentence, so read your recorded answers.
- **Recorded and live runs.** Both use the same event stream. A recorded run always says `REPLAY`, and visitors can skip to the answer.
- **An MCP server.** Other agents can use the same tools at `/api/mcp`.
- **Readable by machines.** `/llms.txt`, Markdown for `Accept: text/markdown`, and a plain `/resume` page.
- **Contact with approval.** The agent drafts a message; only the visitor can send it.
- **Accessible.** Full keyboard use, screen reader announcements, reduced motion, and automated accessibility tests.

## Quick start

You need [Node.js 24](https://nodejs.org) on macOS, Linux or WSL.

```sh
git clone https://github.com/shubooff/agent-portfolio.git
cd agent-portfolio
corepack enable
pnpm install
pnpm dev
```

Open <http://localhost:3000>. The person you see, Robin Vale, is fictional.

## Make it yours

1. Edit `person` at the top of [`agent.config.ts`](agent.config.ts): your name, pronouns and role.
2. Replace the files in [`content/`](content) with your projects, skills, roles and story.
3. Record your own demo answers with `pnpm trace:record --all`. This needs a Claude API key; [no key?](docs/customize.md#without-an-api-key)
4. Run `pnpm format`, then `pnpm check:content`. The second names anything that does not fit.

The full walkthrough is in [docs/customize.md](docs/customize.md).

## Live questions and email

Both are off until you turn them on. Copy [`.env.example`](.env.example) to `.env.local`, or set the variables in your Vercel project.

| Variable | Purpose |
| --- | --- |
| `LIVE_AGENT` | `on` lets visitors ask their own questions |
| `ANTHROPIC_API_KEY` | Your Claude API key |
| `REDIS_URL` | Redis for the rate limits. Required on a deployment for live questions and email |
| `LIVE_DAILY_TOKEN_BUDGET` | Output tokens per day for all visitors together, at least 4800. Required for live questions on a deployment |
| `CONTACT_SEND` | `on` sends real email |
| `CONTACT_TO` | The address that receives messages. Must be your Resend account's address |
| `RESEND_API_KEY` | Your Resend API key |
| `NEXT_PUBLIC_SITE_ORIGIN` | Your site's address. On Vercel the production domain is used when this is empty |

Read [docs/going-live.md](docs/going-live.md) before you turn either on for a public site. It covers cost limits and abuse protection.

## How it works

```
question → gate → agent loop (plan, call, read, answer) → checks → answer
                     │
                     └── tools read content/, nothing else
```

The server turns a run into a list of typed events. A pure reducer folds those events into state, and the page draws that state. A recorded run is the same list read from a file in [`traces/`](traces), so there is one code path for both.

| Path | What it holds |
| --- | --- |
| [`agent.config.ts`](agent.config.ts) | The person, the model, the tools, the questions and the page's words |
| [`content/`](content) | The facts the agent may use |
| [`src/lib/agent/`](src/lib/agent) | The gate, tools, prompt, answer checks and limits |
| [`src/lib/run/`](src/lib/run) | The reducer and the selectors |
| [`src/lib/replay/`](src/lib/replay) | Playing a recorded run |
| [`src/components/`](src/components) | The interface |
| [`tests/`](tests) | Unit tests (Vitest) and browser tests (Playwright) |

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | Start the development server |
| `pnpm build` | Build for production |
| `pnpm format` | Format every file. Run it after editing, or `pnpm check` fails |
| `pnpm check` | Lint, check formatting, check types and run the unit tests |
| `pnpm test:e2e` | Run the browser tests. The first time, run `pnpm exec playwright install chromium` |
| `pnpm check:content` | Validate your content and recorded runs |
| `pnpm check:routes` | After a build, check that no test page or private value is in it |
| `pnpm trace:record --all` | Record the suggested questions with your own API key |

## Contributing

Bug reports and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
