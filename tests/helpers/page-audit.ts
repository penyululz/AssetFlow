import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

/** Wording left over from design work, or a value that failed to load. */
const leftovers = /prototype|figma|screen (index|directory)|workflow directory|simulat|lorem|dummy|preview alternate|compact workspace|switch role|undefined|\bNaN\b|\[object|3\.4 preview|stage \d/i;

/**
 * Looks at each page on a wide screen, a tablet and a phone. Set AUDIT_DIR to keep pictures for a person to look at,
 * and AUDIT_DARK=1 for the dark theme.
 */
export async function audit(page: Page, label: string) {
  const dark = process.env.AUDIT_DARK === "1";
  const folder = process.env.AUDIT_DIR && path.join(process.env.AUDIT_DIR, (dark ? "dark-" : "") + label);
  if (folder) mkdirSync(folder, { recursive: true });
  if (dark) await page.emulateMedia({ colorScheme: "dark" });
  const problems: string[] = [], links = new Set<string>();
  let where = "";
  page.on("pageerror", (e) => problems.push(`${where}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 404/.test(m.text())) problems.push(`${where}: ${m.text().slice(0, 200)}`); });
  /** Checks the page that is open now. */
  async function look(name: string) {
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.waitForTimeout(150);
    for (const [size, width, height] of [["wide", 1440, 900], ["tablet", 820, 1100], ["phone", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(80);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) problems.push(`${name} ${size}: ${over}px too wide`);
      if (folder) await page.screenshot({ path: path.join(folder, `${name}-${size}.png`), fullPage: true, animations: "disabled" });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const left = (await page.locator("body").innerText()).match(leftovers);
    if (left) problems.push(`${name}: says "${left[0]}"`);
    for (const href of await page.locator("a[href^='/']").evaluateAll((all) => all.filter((a) => a.getClientRects().length).map((a) => a.getAttribute("href")!))) links.add(href);
    const unnamed = await page.locator("button:visible, a:visible").evaluateAll((all) => all.filter((e) => !(e.textContent || e.getAttribute("aria-label") || e.getAttribute("title") || "").trim()).map((e) => e.outerHTML.slice(0, 90)));
    if (unnamed.length) problems.push(`${name}: unnamed ${unnamed}`);
    for (const v of (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations)
      problems.push(`${name}: ${v.id} ${v.nodes.slice(0, 2).map((n) => n.html.slice(0, 120)).join(" ~ ")}`);
  }
  async function open(route: string) {
    where = route.replace(/\?lab=[^&]*/, "").replace(/lab=[^&]*&?/, "").replace(/[0-9a-f-]{36}/g, "id").replace(/%20/g, " ") || "home";
    const answer = await page.goto(route);
    if (answer?.status() !== 200) { problems.push(`${where}: opens with ${answer?.status()}`); return; }
    await page.locator("main").first().waitFor();
    await look(where === "/" ? "home" : where.replace(/[^\w]+/g, "-").replace(/^-/, ""));
  }
  /** Every link seen must open. */
  async function finish(pages: number) {
    for (const href of links) {
      const answer = await page.request.get(href);
      if (answer.status() !== 200) problems.push(`link ${href} answers ${answer.status()}`);
    }
    console.log(`${label}: ${pages} pages, ${links.size} links`);
    return problems;
  }
  return { open, look, finish, at: (name: string) => { where = name; } };
}
