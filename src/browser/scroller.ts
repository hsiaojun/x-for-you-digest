import type { Page } from "playwright";

export async function scrollFeed(page: Page, viewportRatio: number): Promise<void> {
  await page.evaluate((ratio) => window.scrollBy(0, Math.floor(window.innerHeight * ratio)), viewportRatio);
}
