# Contributing

## Rules

The full list is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short:

- Pixels and bytes in, pixels and bytes out. No DOM, canvas or network in the core, and the same bytes in a browser, a
  worker and Node.
- ESM only, one file per module. Inputs are never changed.
- One error class per package, with a `code` and a message that says what to do.
- Every limit is an option with a safe default, because files come from strangers.
- Lossless means lossless.
- Write code from the public specifications, and name the specification in the file header. Do not copy code from
  other encoders, PDF tools or paid products.
- New dependencies need a good reason and a compatible licence.

## Checks

```sh
npm ci
npm run format:check   # npm run format fixes it
npm run lint
npm run build
npm run typecheck
npm test
npm run size           # size budgets
npm run check:packages # packs, checks and installs the packages (needs the npm registry)
npx playwright install --with-deps
npm run test:browser
```

To use a Chromium that is already installed, set `PW_CHROMIUM` to its path and add `-- --project=chromium`.

CI runs all of these on every pull request. A bug fix comes with a test that fails without it.
