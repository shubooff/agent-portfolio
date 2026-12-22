# Content

Everything the agent can say comes from this folder. The page, the tools, the MCP server, `/llms.txt` and `/resume` all read it.

| Path | Holds |
| --- | --- |
| `about.ts` | Story, principles, what is happening now, and contact details |
| `projects/` | One project per file |
| `roles/` | One role per file, with the projects that prove it |
| `skills/` | One area per file, each skill with its level |
| `lab/` | Side projects, one per file |

Files are validated when the site is built. See [docs/customize.md](../docs/customize.md) for the rules and [`src/lib/schema/content.ts`](../src/lib/schema/content.ts) for every field.
