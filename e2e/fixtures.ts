import { expect, test as base } from '@playwright/test';

export const DEMO = 'http://localhost:4173/';
export const HARNESS = 'http://localhost:4174/';

/** Every test also fails on a console error, a page error or a request that leaves this machine. */
export const test = base.extend<{ guard: void }>({
  guard: [
    async ({ context }, use) => {
      const problems: string[] = [];
      context.on('console', (message) => {
        if (message.type() === 'error') problems.push(`console: ${message.text()}`);
      });
      context.on('weberror', (error) => problems.push(`page error: ${error.error().message}`));
      context.on('request', (request) => {
        const url = new URL(request.url());
        const local = url.protocol === 'data:' || url.protocol === 'blob:' || url.hostname === 'localhost';
        if (!local) problems.push(`request to ${url.href}`);
      });
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
