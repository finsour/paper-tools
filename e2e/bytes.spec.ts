import * as jbig2 from 'jbig2-encoder';
import * as pdfslim from '@finsour/pdfslim';
import * as scanclean from 'scanclean';
import { expect, HARNESS, test } from './fixtures';
import { outputHashes } from './outputs';

test('the browser makes the same bytes as Node', async ({ page }) => {
  const inNode = await outputHashes({ jbig2, scanclean, pdfslim });
  await page.goto(HARNESS);
  const inBrowser = await page.evaluate(() => window.harness.outputHashes());
  expect(inBrowser).toEqual(inNode);
});
