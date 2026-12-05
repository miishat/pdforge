// Search results follow edits: changing the text or the pages runs the search again on its own.
import { expect, test, type Page } from "./helpers";
import { fileURLToPath } from "node:url";

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const view = (page: Page) => page.locator(".doc-view:not([hidden])");
const mode = (page: Page, name: string) => view(page).getByRole("tab", { name, exact: true }).click();
const status = (page: Page) => view(page).locator(".searchbar__status");

async function open(page: Page, name: string) {
  await page.goto("/");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: /Open a PDF/ }).click()]);
  await chooser.setFiles(fixture(name));
  await expect(view(page).locator('.page[data-index="0"] canvas.page__canvas')).toHaveAttribute("data-rendered", "true");
}

async function find(page: Page, word: string, expected: string | RegExp) {
  await page.keyboard.press("Control+f");
  await view(page).getByLabel("Find in document").fill(word);
  await expect(status(page)).toHaveText(expected);
}

test("deleting a page updates the search results", async ({ page }) => {
  await open(page, "sample.pdf");
  // "page" is on every page, twice on the landscape one.
  await find(page, "page", "1 of 6");
  await mode(page, "Organize");
  const cards = view(page).locator(".org-card");
  await cards.nth(1).click();
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(4);
  await mode(page, "Read");
  await expect(status(page)).toHaveText(/ of 5$/);
  // And undoing brings the page, and its result, back.
  await page.keyboard.press("Control+z");
  await expect(status(page)).toHaveText(/ of 6$/);
});

test("editing text updates the search results", async ({ page }) => {
  await open(page, "sample.pdf");
  await find(page, "five", "1 of 1");
  await mode(page, "Edit");
  await view(page).getByRole("button", { name: "Edit text" }).click();
  await view(page).getByRole("button", { name: "Edit text: Page one of five." }).click();
  const input = page.getByLabel("Edit line");
  await input.fill("Page one.");
  await input.press("Enter");
  await mode(page, "Read");
  await expect(status(page)).toHaveText(/no results/i);
});

/** A PDF of `count` pages, each with "Page N" and one more line. */
async function bigPdf(count: number): Promise<Buffer> {
  const mupdf = await import("mupdf");
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const resources = doc.addObject({ Font: { F1: font } });
  for (let i = 0; i < count; i++) {
    const content = `BT /F1 24 Tf 72 720 Td (Page ${i + 1}) Tj ET\nBT /F1 12 Tf 72 680 Td (A large file for search tests.) Tj ET\n`;
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, content));
  }
  return Buffer.from(doc.saveToBuffer("compress").asUint8Array());
}

test("the results list stays put while results from earlier pages arrive", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: /Open a PDF/ }).click()]);
  await chooser.setFiles({ name: "big.pdf", mimeType: "application/pdf", buffer: await bigPdf(8000) });
  await expect(view(page).locator('.page[data-index="0"] canvas.page__canvas')).toHaveAttribute("data-rendered", "true");
  await view(page).getByLabel("Page number").fill("4000");
  await view(page).getByLabel("Page number").press("Enter");
  await page.keyboard.press("F4");
  await page.keyboard.press("Control+f");
  await view(page).getByLabel("Find in document").fill("Page");
  await view(page).getByRole("tab", { name: "Search results" }).click();
  // Once there are plenty of results from page 4000 on, scroll into them as if reading.
  await expect(status(page)).toHaveText(/^[\d,]+ of [\d,]{5,}/, { timeout: 30_000 });
  const list = view(page).locator(".sidebar__content");
  await list.evaluate((el) => (el.scrollTop += 3000));
  const topHeading = () =>
    list.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      return [...el.querySelectorAll(".results__page")].find((h) => h.getBoundingClientRect().bottom > top)?.textContent ?? null;
    });
  // The list draws the rows for the new position a moment after the scroll.
  await expect.poll(topHeading).not.toBeNull();
  const before = await topHeading();
  // The results from pages 1 to 3999 go in front of these; the rows on screen don't move.
  await expect(status(page)).toHaveText("4,000 of 8,000", { timeout: 60_000 });
  expect(await topHeading()).toBe(before);
});
