# Going live

A new deployment answers with recorded runs and sends no email. This page explains what to set up before you change that.

Set every key and switch below for the **Production** environment only. Preview deployments never call the model and never send email, so they do not need them.

## Live questions

Every live question costs money. You need all of these:

1. `ANTHROPIC_API_KEY`: use a separate key for this site, and set a monthly spend limit in the [Claude Console](https://platform.claude.com). **That limit is what caps your bill.**
2. `REDIS_URL`: a Redis database, for example from the Vercel Marketplace. It stores the rate limits.
3. `LIVE_DAILY_TOKEN_BUDGET`: the most output tokens the site may use per day. When it runs out, live questions rest until midnight UTC and recorded runs keep working.
4. `LIVE_AGENT=on`.

### Choosing a daily budget

The budget counts **output** tokens only. A typical answer writes 250 to 400 of them and reads 5,000 to 7,000 input tokens, so the real cost is several times what the output alone suggests. Use the budget to spread questions over the day, and the Console limit to control money.

Each run reserves 4,800 tokens while it plays and returns what it did not use. A budget below 4,800 therefore refuses every question. `100000` is a reasonable start: about 250 answers a day.

### What protects the endpoint

- [Vercel BotID](https://vercel.com/docs/botid) turns away simple bots. Its basic mode does not stop an automated real browser, so do not rely on it alone.
- Each visitor can ask 10 questions in 10 minutes and 15 a day. The counters' keys hold a hash of the IP address, and they are deleted after 10 minutes and at midnight UTC.
- The gate rejects long questions, known injection phrases, unrelated topics and personal data before the model is called.
- A run stops after 4 steps and 12 tool calls.
- The model can only read your content. It has no web access and cannot send anything.

These limits count IP addresses, so someone with many addresses can still use up the day's budget. People who share an address, such as an office, also share its 15 questions. For another layer, add a [rate limit rule](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) for `/api/agent` and `/api/contact` in the Vercel Firewall. It stops a flood before your code runs.

No filter stops every prompt injection. Do not put anything in `content/` that you would not publish.

## Email

1. Create a [Resend](https://resend.com) account and API key, and set `RESEND_API_KEY`.
2. Set `CONTACT_TO` to **the address of that Resend account**. The template sends from Resend's test address, which delivers nowhere else. To use another recipient, verify a domain in Resend and change `TEST_SENDER` in [`dispatch.ts`](../src/lib/agent/dispatch.ts).
3. Set `REDIS_URL`, as above. Without it a deployment refuses to send.
4. Set `CONTACT_SEND=on`.

Visitors can never choose the recipient. Each one can send 3 messages in 10 minutes and 5 a day, and the site sends at most 50 a day. The numbers are in [`contact-limit.ts`](../src/lib/agent/contact-limit.ts).

## Your domain

On Vercel the production domain is picked up automatically. Anywhere else, set `NEXT_PUBLIC_SITE_ORIGIN`, for example `https://example.com`. The MCP command, `/llms.txt` and the social image use it.

Live questions and email run on Vercel only, because the bot check needs it. Recorded runs work on any Node.js host.
