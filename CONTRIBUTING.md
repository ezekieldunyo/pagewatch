# Contributing to Pagewatch

Thanks for taking a look. Bug reports, fixes and new noise-filtering rules
are all welcome.

## Setup

You need Node 22+, pnpm (`corepack enable pnpm`) and Docker.

```sh
pnpm install                  # also installs the pre-commit hook
docker compose up -d --wait   # Postgres, Redis, Mailpit
cp .env.example .env          # then fill in SECRETS_ENCRYPTION_KEY (see the comment)
pnpm db:migrate
pnpm test
```

The README has the full quickstart and the list of scripts.

## Ground rules

- **Tests never call Context.dev.** Real API calls cost credits. Tests use
  recorded fixtures (`src/contextdev/fixtures/`) and the `FakeFetcher`, and
  `test/setup.ts` makes any real call throw. To add a fixture, record one with
  `pnpm record-fixture <url>`, which makes one real call.
- **Keep Context.dev behind `src/contextdev/`.** The rest of the code only
  sees `PageFetcher` and `FetchResult`, never the API's response shape.
- **Every URL entered in the dashboard or API goes through `src/security/url-safety.ts`** before
  it's stored or fetched. This matters most for webhook URLs, which the
  server fetches itself.
- **Page content is untrusted.** The dashboard renders it as text only.
  ESLint bans `dangerouslySetInnerHTML` and `innerHTML` in `web/`.
- **Secrets only in `.env`.** If you add an environment variable, document it
  in `.env.example` with a comment, and validate it in `src/config.ts`.
- **Schema changes:** run `pnpm db:generate` to create a Drizzle migration.
  Migrations must not drop data without a discussion first.

## Before you open a pull request

```sh
pnpm lint && pnpm typecheck && pnpm test
```

The pre-commit hook runs lint and typecheck. CI runs all three, plus
`pnpm build`.

- Add tests with every change. A bug fix should come with a test that fails
  without it.
- Keep commits small, with [conventional commit](https://www.conventionalcommits.org/)
  messages: `feat:`, `fix:`, `test:`, `docs:`, `chore:`.
- If you change normalization rules or `config/boilerplate.json`:
  - add a case to `test/corpus/` that shows the problem;
  - remember that stored hashes go stale, and existing installs need
    `pnpm rehash-snapshots`.

## Reporting security issues

Please don't open a public issue. See [SECURITY.md](SECURITY.md).
