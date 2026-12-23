import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { inspectPdf } from '@finsour/pdfslim';
import { DEMO, expect, test } from './fixtures';

/** Clicks a button and returns the bytes of the file it downloads. */
async function downloaded(page: Page, button: string) {
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: button }).click();
  const download = await waiting;
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

const PNG = [0x89, 0x50, 0x4e, 0x47];

test.beforeEach(async ({ page }) => {
  await page.goto(DEMO);
});

test('compresses the example PDF', async ({ page }) => {
  await page.locator('#compress').getByRole('button', { name: 'Try an example' }).click();
  await expect(page.locator('#pdf-status')).toHaveText('Done.');
  await expect(page.locator('#pdf-changed')).toHaveText('1 of 1');
  const file = await downloaded(page, 'Download PDF');
  expect(file.name).toBe('example-small.pdf');
  expect((await inspectPdf(file.bytes)).pages).toBe(1);
});

test('says when a file is not a PDF', async ({ page }) => {
  await page.getByLabel('Choose a PDF, or drop it here').setInputFiles({
    name: 'note.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('not a PDF'),
  });
  await page.getByRole('button', { name: 'Compress', exact: true }).click();
  await expect(page.locator('#pdf-status')).toContainText('PDF');
  await expect(page.getByRole('button', { name: 'Download PDF' })).toBeHidden();
});

test('cleans the example photo and saves a PNG and a tiny PDF', async ({ page }) => {
  await page.getByRole('tab', { name: 'Clean a scan' }).click();
  await page.locator('#scan').getByRole('button', { name: 'Try an example' }).click();
  await expect(page.locator('#scan-status')).toHaveText('Done.');
  const png = await downloaded(page, 'Download PNG');
  expect([...png.bytes.subarray(0, 4)]).toEqual(PNG);

  await page.getByLabel('Black and white').check();
  await expect(page.locator('#size-jbig2')).toContainText('KB');
  const pdf = await downloaded(page, 'Save as tiny PDF');
  expect(await inspectPdf(pdf.bytes)).toMatchObject({ pages: 1, images: 1 });
});

test('cuts out the example signature', async ({ page }) => {
  await page.getByRole('tab', { name: 'Cut out a signature' }).click();
  await page.locator('#sign').getByRole('button', { name: 'Try an example' }).click();
  await expect(page.locator('#sign-status')).toHaveText('Done.');
  const png = await downloaded(page, 'Download PNG');
  expect([...png.bytes.subarray(0, 4)]).toEqual(PNG);
});

test('tabs work with the keyboard and nothing is wider than a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('tab', { name: 'Compress a PDF' }).focus();
  for (const name of ['Clean a scan', 'Cut out a signature', 'Compress a PDF']) {
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name })).toBeFocused();
    await expect(page.getByRole('tabpanel', { name })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }
});
