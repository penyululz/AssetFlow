import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { todayIn } from "../../lib/domain/weeks";
import { api, createLab, mutate, unique } from "./helpers";

type Item = { item: { id: string; tag: string } };
type Loan = { checkout: { id: string; ref: string } };
const day = (offset: number) => new Date(Date.parse(`${todayIn()}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

const noViolations = async (page: Page, where: string) => {
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(found.violations.map((one) => `${where}: ${one.id} ${one.nodes.map((node) => node.target).join(" ")}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${where} scrolls sideways`).toBeLessThanOrEqual(0);
};

test("an asset nobody has checked yet is offered to lend, and choosing it opens its hand-out form", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Lend Lab"));
  const name = unique("New camera");
  const broken = unique("Broken camera");
  const add = (called: string) => mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: called });
  await add(name);
  const { item } = await add(broken);
  const { options } = (await (await local.get("/api/reference?field=functional_condition")).json()) as { options: { id: string; label: string }[] };
  await mutate(local, "assessment.create", { itemId: item.id, groups: [{ quantity: 1, functionalConditionId: options.find((one) => /not working/i.test(one.label))!.id }] });
  const earlier = unique("Aisha Rahman");
  const other = await add(unique("Lent before"));
  await mutate(local, "checkout.create", { itemId: other.item.id, quantity: 1, recipientKind: "person", recipientName: earlier });
  await local.dispose();

  await page.goto("/checkouts");
  await page.getByRole("link", { name: "Choose something to lend" }).click();
  await expect(page.getByRole("button", { name: "Can be lent now" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Search", { exact: true }).fill("camera");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText(broken)).toHaveCount(0);
  await page.getByRole("link", { name, exact: true }).click();

  const form = page.getByTestId("handout-form");
  const who = form.getByLabel("Their name, and a way to contact them");
  await expect(who).toBeFocused();
  // Whoever borrowed before is offered, so the same person is written the same way.
  await expect(form.locator(`datalist option[value="${earlier}"]`)).toHaveCount(1);
  await who.fill(earlier);
  await form.getByRole("button", { name: "Hand out" }).click();
  await expect(page.getByTestId("custody-summary")).toHaveText("Checked out.");
  await expect(form).toHaveCount(0);
});

test("one person's loans are found, one is given more time, and the rest come back together (accessibility checked on the way)", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Loans Lab"));
  const person = unique("Carla Diaz");
  const refs: string[] = [];
  for (const [index, name] of ["Laptop", "Headset", "Projector"].entries()) {
    const { item } = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique(name) });
    refs.push((await mutate<Loan>(local, "checkout.create", { itemId: item.id, quantity: 1, recipientKind: "person", recipientName: index === 2 ? unique("Someone else") : person, dueDate: day(2) })).checkout.ref);
  }
  await local.dispose();

  await page.goto("/checkouts");
  await page.getByLabel("Find a loan").fill(person.toLowerCase());
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const list = page.getByTestId("checkouts").locator("> li");
  await expect(list).toHaveCount(2);
  await expect(page.getByTestId("loan-count")).toHaveText(`2 loans matching “${person.toLowerCase()}”`);
  await expect(page).toHaveURL(/\/checkouts\?q=/);

  // More time for one. A date in the past is refused, with what was typed kept.
  await page.getByRole("button", { name: `Change return date of ${refs[0]}` }).click();
  const due = page.getByTestId("due-form");
  await expect(due.getByLabel("Now due back")).toHaveValue(day(2));
  await due.getByLabel("Note (optional)").fill("Working from home");
  await due.getByLabel("Now due back").fill(day(-1));
  await due.getByRole("button", { name: "Save the new date" }).click();
  await expect(due.getByRole("alert")).toContainText("The return date cannot be in the past.");
  await expect(due.getByLabel("Note (optional)")).toHaveValue("Working from home");
  await noViolations(page, "changing the date");
  await due.getByLabel("Now due back").fill(day(20));
  await due.getByRole("button", { name: "Save the new date" }).click();
  await expect(due).toHaveCount(0);
  const changed = list.filter({ hasText: refs[0]! });
  await expect(changed).toContainText("Return date changed to");
  await expect(changed).toContainText("Working from home");

  // Both come back in one step.
  await page.getByLabel("Select all 2 shown").check();
  await noViolations(page, "loans ticked");
  const bar = page.getByTestId("bulk-bar");
  await expect(bar).toContainText("2 loans selected");
  await bar.getByLabel("Note (optional)").fill("Left the company");
  await bar.getByRole("button", { name: "Record all 2 returns" }).click();
  await expect(page.getByText(`Nothing that is out matches “${person.toLowerCase()}”`)).toBeVisible();
  await page.getByLabel("Show returned as well").check();
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("Left the company");
  // The one that belongs to somebody else is still out.
  await page.getByLabel("Find a loan").fill(refs[2]!);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(list).toHaveCount(1);
  await expect(list).toContainText("Out");
});

test("several assets are handed to one person together, and what cannot go is named (accessibility checked)", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Kit Lab"));
  const word = unique("Starter");
  const add = async (name: string, more: Record<string, unknown> = {}) => (await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: `${word} ${name}`, ...more })).item;
  await add("laptop");
  await add("headset");
  const cables = await add("cables", { tracking: "group", quantity: 9 });
  await local.dispose();
  const person = unique("New colleague");

  await page.goto(`/inventory?bucket=lend&q=${encodeURIComponent(word)}`);
  // Row by row: on a narrow screen the table's heading, with its own tick box, is not shown.
  const boxes = page.getByRole("checkbox", { name: new RegExp(`^Select ${word}`) });
  await expect(boxes).toHaveCount(3);
  for (const box of await boxes.all()) await box.check();
  await page.getByRole("button", { name: "Hand out selected" }).click();
  const form = page.getByTestId("bulk-lend");
  await expect(form.getByRole("heading", { name: "Hand out 2 assets" })).toBeVisible();
  await expect(form.getByRole("list", { name: "Assets left out" })).toContainText(`${cables.tag} ${word} cables is a group: open it to say how many go.`);
  await form.getByRole("button", { name: "Hand out 2 assets" }).click();
  await expect(form.getByRole("alert")).toContainText("Enter the person's name.");
  await noViolations(page, "handing out several");
  await form.getByLabel("Their name, and a way to contact them").fill(person);
  await form.getByRole("button", { name: "Hand out 2 assets" }).click();
  await expect(page.getByText(`Handed 2 assets to ${person}.`)).toBeVisible();
  await expect(page.getByTestId("result-count")).toHaveText("1 asset");
});

test("a slow answer to an earlier search never appears under a later one", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Slow Lab"));
  const [first, second] = [unique("Anna"), unique("Bruno")];
  for (const recipientName of [first, second]) {
    const { item } = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Radio") });
    await mutate<Loan>(local, "checkout.create", { itemId: item.id, quantity: 1, recipientKind: "person", recipientName });
  }
  await local.dispose();
  // The first search is held back until the second one has been answered.
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route((url) => url.pathname === "/api/checkouts" && url.searchParams.get("q") === first, async (route) => {
    const answer = await route.fetch();
    await held;
    await route.fulfill({ response: answer });
  });
  await page.goto("/checkouts");
  const list = page.getByTestId("checkouts");
  await expect(list).toContainText(second);
  const search = async (who: string) => {
    await page.getByLabel("Find a loan").fill(who);
    await page.getByRole("button", { name: "Search", exact: true }).click();
  };
  await search(first);
  // While it is looking it says so, and nothing can be ticked for returning.
  await expect(page.getByTestId("loan-count")).toHaveText("Searching…");
  await expect(list.getByRole("checkbox").first()).toBeDisabled();
  await search(second);
  await expect(page.getByTestId("loan-count")).toHaveText(`1 loan matching “${second}”`);
  const late = page.waitForResponse((response) => new URL(response.url()).searchParams.get("q") === first);
  letGo();
  await late;
  await expect(list).toContainText(second);
  await expect(list).not.toContainText(first);
  await expect(page.getByTestId("loan-count")).toHaveText(`1 loan matching “${second}”`);
});

for (const [where, path, label] of [["Loans", "/checkouts", "Find a loan"], ["Assets", "/inventory", "Search"]] as const) {
  test(`what is typed after a search in ${where} is not overwritten when the address catches up`, async ({ page, playwright, baseURL }) => {
    const local = await api(playwright.request, baseURL!);
    await createLab(local, unique("Typing Lab"));
    await local.dispose();
    await page.goto(path);
    await page.waitForFunction(() => (window as unknown as { __lr3Ready?: boolean }).__lr3Ready === true);
    // The address is slow to follow: what asks the server for it is held back until the next name has been typed.
    let letGo = () => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    await page.route((url) => url.pathname === path && url.searchParams.get("q") === "first", async (route) => {
      await held;
      await route.continue();
    });
    const box = page.getByLabel(label, { exact: true });
    await box.fill("first");
    await box.press("Enter");
    await box.fill("second name");
    letGo();
    await expect(page).toHaveURL(/q=first/);
    // Long enough for the page to have taken the new address in.
    await page.waitForTimeout(300);
    await expect(box).toHaveValue("second name");
    // A link from elsewhere is a real change, and the box follows it.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Find or jump" });
    await palette.getByRole("combobox").fill("from elsewhere");
    await palette.getByText(where === "Loans" ? "Find “from elsewhere” in loans" : "Find “from elsewhere” in assets").click();
    await expect(box).toHaveValue("from elsewhere");
  });
}

test("a hand-out form that was closed stays closed when its tab is opened again", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Reopen Lab"));
  const { item } = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "group", quantity: 8, name: unique("Radios") });
  await local.dispose();
  await page.goto(`/inventory/${item.id}?tab=custody&lend=1`);
  const form = page.getByTestId("handout-form");
  await expect(form).toBeVisible();
  await expect(page).toHaveURL(/tab=custody$/);
  await form.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Loans" }).click();
  await expect(page.getByTestId("custody-summary")).toBeVisible();
  await expect(form).toHaveCount(0);
});

test("choosing a filter keeps what stands in the search box, and applies it", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Box Lab"));
  const word = unique("Beamer");
  for (const [name, kind] of [[`${word} lamp`, "tool"], [`${word} case`, "equipment"]]) await mutate(local, "item.create", { labId: lab.id, kind, tracking: "individual", name });
  await local.dispose();
  await page.goto("/inventory");
  const box = page.getByLabel("Search", { exact: true });
  await box.fill(word);
  await page.getByLabel("Category", { exact: true }).selectOption("tool");
  await expect(page.getByTestId("result-count")).toHaveText("1 asset");
  await expect(box).toHaveValue(word);
  await expect(page).toHaveURL(/kind=tool/);
  await expect(box).toHaveValue(word);
});

test("a list that could not be loaded says so, and does not speak of saving", async ({ page }) => {
  await page.route((url) => url.pathname === "/api/checkouts", (route) => route.abort());
  await page.goto("/checkouts");
  await expect(page.getByText("Could not load this. Nothing was changed. Try again.")).toBeVisible();
  await expect(page.getByText(/saved/)).toHaveCount(0);
});

test("a borrower typed into Assets, or the search box, leads to their loans", async ({ page, playwright, baseURL }) => {
  const local = await api(playwright.request, baseURL!);
  const lab = await createLab(local, unique("Search Lab"));
  const person = unique("Zoltan");
  const { item } = await mutate<Item>(local, "item.create", { labId: lab.id, kind: "equipment", tracking: "individual", name: unique("Tablet") });
  await mutate<Loan>(local, "checkout.create", { itemId: item.id, quantity: 1, recipientKind: "person", recipientName: person });
  await local.dispose();
  await page.goto(`/inventory?q=${encodeURIComponent(person)}`);
  await page.getByRole("link", { name: `Look for “${person}” in loans instead` }).click();
  await expect(page.getByTestId("checkouts")).toContainText(item.tag);
  await page.goto("/");
  // The shortcut is handled by the page's script, so wait until it is running before pressing the keys.
  await page.waitForFunction(() => (window as unknown as { __lr3Ready?: boolean }).__lr3Ready === true);
  await page.keyboard.press("Control+k");
  await page.locator("#palette-input").fill(person);
  await page.getByText(`Find “${person}” in loans`).click();
  await expect(page.getByTestId("checkouts")).toContainText(item.tag);
});
