import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { buildRegistry, type Registry } from "@/lib/content/build";
import { parseContentEntries } from "@/lib/content/load";
import config from "../sample-site/agent.config";
import { e2eOrigin } from "./helpers/origin";

// With JavaScript disabled, /resume is complete in the HTML. The registry is built from the content
// files as scripts/check-content.mjs builds it, because Playwright's loader has no
// `import.meta.glob`.

const root = path.resolve(import.meta.dirname, "../sample-site");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

async function contentRegistry(): Promise<Registry> {
  const modules: Record<string, unknown> = {};
  for (const file of files(path.join(root, "content"))) {
    modules[`/${path.relative(root, file).split(path.sep).join("/")}`] = await import(
      pathToFileURL(file).href
    );
  }
  return buildRegistry(config, parseContentEntries(modules));
}

const words = config.ui.resume;

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const) {
  test.describe(`/resume without JavaScript at ${viewport.width}`, () => {
    test.use({ javaScriptEnabled: false, viewport });

    test("is complete: identity, every section and every item under its id, in order", async ({
      page,
    }) => {
      const registry = await contentRegistry();
      const response = await page.goto("/resume");
      expect(response?.status()).toBe(200);

      await expect(page).toHaveTitle(`${config.identity.name} · ${words.title}`);
      await expect(page.locator("h1")).toHaveText(config.identity.name);
      await expect(page.locator(".cv__role")).toContainText(config.identity.role);
      await expect(page.locator(".cv__summary")).toContainText(config.identity.summary);
      await expect(page.locator('a[href="/"]').first()).toHaveText(words.back);
      await expect(page.locator('nav a[rel="me"]')).toHaveCount(config.links.length);

      const headings = [words.links, words.about, words.roles, words.projects, words.skills];
      if (registry.lab.length > 0) headings.push(words.lab);
      await expect(page.locator("h2")).toHaveText(headings);

      await expect(page.locator(`section#${registry.about.id}`)).toContainText(
        registry.about.story,
      );
      for (const principle of registry.about.principles) {
        await expect(page.locator(`li#${principle.id}`)).toHaveText(principle.text);
      }

      const ids = async (selector: string): Promise<string[]> =>
        page.locator(selector).evaluateAll((nodes) => nodes.map((node) => node.id));
      expect(await ids('section[aria-labelledby="cv-roles"] li[id]')).toEqual(
        registry.roles.map((role) => role.id),
      );
      expect(await ids('section[aria-labelledby="cv-projects"] article[id]')).toEqual(
        registry.projects.map((project) => project.id),
      );
      expect(await ids('section[aria-labelledby="cv-skills"] tr[id]')).toEqual(
        registry.skills.map((skill) => skill.id),
      );
      expect(await ids('section[aria-labelledby="cv-lab"] li[id]')).toEqual(
        registry.lab.map((item) => item.id),
      );
      for (const skill of registry.skills) {
        for (const item of skill.items) {
          await expect(page.locator(`section[aria-labelledby="cv-skills"]`)).toContainText(
            item.name,
          );
        }
      }
      // Every role's proof links to a project on the same page.
      for (const role of registry.roles) {
        for (const id of role.proof) {
          await expect(page.locator(`li#${role.id} a[href="#${id}"]`)).toHaveCount(1);
          await expect(page.locator(`#${id}`)).toHaveCount(1);
        }
      }
    });

    test("links each project's addresses, and gives a role's company and years", async ({
      page,
    }) => {
      const registry = await contentRegistry();
      await page.goto("/resume");
      for (const project of registry.projects) {
        const links = page.locator(`article#${project.id} a`);
        await expect(links, project.id).toHaveText(
          project.links.map((link) => `${link.label}, ${project.title}`),
        );
        for (const [n, link] of project.links.entries()) {
          await expect(links.nth(n)).toHaveAttribute("href", link.href);
        }
        const { from, to } = project.period;
        await expect(page.locator(`article#${project.id} time`)).toHaveText(
          to === null || to === from ? [from] : [from, to],
        );
      }
      for (const role of registry.roles) {
        if (role.company === null) continue;
        await expect(page.locator(`li#${role.id} .cv__meta`)).toContainText(role.company);
      }
    });

    test("tags every sample: the summary, about and each sample item", async ({ page }) => {
      const registry = await contentRegistry();
      await page.goto("/resume");
      const tag = ".cv__sample";
      await expect(page.locator(`.cv__summary ${tag}`)).toHaveCount(config.identity.sample ? 1 : 0);
      await expect(page.locator(`section#${registry.about.id} > p ${tag}`)).toHaveCount(
        registry.about.sample ? 1 : 0,
      );
      const items = [...registry.roles, ...registry.projects, ...registry.lab];
      for (const item of items) {
        await expect(page.locator(`#${item.id} h3 ${tag}`), item.id).toHaveCount(
          item.sample ? 1 : 0,
        );
      }
      for (const skill of registry.skills) {
        await expect(page.locator(`tr#${skill.id} th ${tag}`), skill.id).toHaveCount(
          skill.sample ? 1 : 0,
        );
      }
      for (const node of await page.locator(tag).all()) await expect(node).toHaveText(words.sample);
    });

    test("carries the ProfilePage JSON-LD and the Open Graph image", async ({ page }) => {
      const registry = await contentRegistry();
      await page.goto("/resume");
      const text = await page.locator('script[type="application/ld+json"]').textContent();
      const data: unknown = JSON.parse(text ?? "null");
      expect(data).toEqual({
        "@context": "https://schema.org",
        "@type": "ProfilePage",
        mainEntity: {
          "@type": "Person",
          name: config.identity.name,
          jobTitle: config.identity.role,
          description: `${registry.hasSamples ? "SAMPLE CONTENT — " : ""}${config.identity.summary}`,
          url: `${e2eOrigin(process.env.NEXT_PUBLIC_SITE_ORIGIN)}/`,
          sameAs: config.links.filter((link) => link.kind !== "email").map((link) => link.href),
        },
      });
      // The descriptions shown by search results and link previews say SAMPLE CONTENT first while
      // samples remain, as the JSON-LD does.
      const description = `${registry.hasSamples ? "SAMPLE CONTENT — " : ""}${config.identity.summary}`;
      for (const selector of [
        'meta[name="description"]',
        'meta[property="og:description"]',
        'meta[name="twitter:description"]',
      ]) {
        await expect(page.locator(selector), selector).toHaveAttribute("content", description);
      }
      const image = page.locator('meta[property="og:image"]');
      await expect(image).toHaveAttribute("content", /\/opengraph-image(\?|$)/);
      await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
        "content",
        "summary_large_image",
      );
    });
  });
}

test.describe("the top bar without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("links to /resume, and the link works", async ({ page }) => {
    await page.goto("/");
    const link = page.locator('[data-region="top-bar"] [data-part="resume"]');
    await expect(link).toHaveAttribute("href", "/resume");
    await expect(link).toHaveText(config.ui.top.resume);
    await link.click();
    await expect(page).toHaveURL(/\/resume$/);
    await expect(page.locator("h1")).toHaveText(config.identity.name);
  });
});

// On a phone the résumé link sits right under the brand. Its hit area must not take any of the
// brand's box and must still be a 24 × 24 px target, so `elementFromPoint` is read over every pixel
// of each box.
for (const width of [390, 360]) {
  test(`the résumé link's tap area leaves the brand's whole box to the brand at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const hits = await page.evaluate(() => {
      const brand = document.querySelector('[data-region="top-bar"] .brand');
      const link = document.querySelector('[data-region="top-bar"] [data-part="resume"]');
      if (brand === null || link === null) throw new Error("no brand or résumé link");
      const b = brand.getBoundingClientRect();
      const stolen: string[] = [];
      for (let y = Math.ceil(b.top); y < b.bottom; y += 1) {
        for (let x = Math.ceil(b.left); x < b.right; x += 1) {
          const hit = document.elementFromPoint(x, y);
          if (hit === null || !brand.contains(hit)) stolen.push(`${String(x)},${String(y)}`);
        }
      }
      // The link's own hit area: the points around its box that resolve into it.
      const l = link.getBoundingClientRect();
      const xs = new Set<number>();
      const ys = new Set<number>();
      for (let y = Math.floor(l.top) - 20; y < l.bottom + 20; y += 1) {
        for (let x = Math.floor(l.left) - 20; x < l.right + 20; x += 1) {
          const hit = document.elementFromPoint(x, y);
          if (hit !== null && link.contains(hit)) {
            xs.add(x);
            ys.add(y);
          }
        }
      }
      return {
        stolen: stolen.length,
        first: stolen.slice(0, 3),
        width: xs.size === 0 ? 0 : Math.max(...xs) - Math.min(...xs) + 1,
        height: ys.size === 0 ? 0 : Math.max(...ys) - Math.min(...ys) + 1,
      };
    });
    expect(hits.stolen, `brand points that hit something else: ${hits.first.join(" ")}`).toBe(0);
    expect(hits.width).toBeGreaterThanOrEqual(24);
    expect(hits.height).toBeGreaterThanOrEqual(24);
  });
}
