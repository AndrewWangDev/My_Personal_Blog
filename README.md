# Andrew Wang Dev

A personal site for publishing engineering articles, showcasing projects, and sharing developer tools. [Astro](https://astro.build/) renders the site on Cloudflare Workers, with content and reader accounts stored in D1.

**[Visit the site](https://andrewwangdev.com/)** · [Browse resources](https://andrewwangdev.com/resources/) · [Subscribe via RSS](https://andrewwangdev.com/rss.xml) · [Run locally](#run-locally)

## Explore the site

- **Read and discuss.** Follow original articles and technology news in one feed. Reply to comments, leave a guestbook entry, or save articles and tools to your account.
- **Find a tool.** Search by tool name, author, or tag, then open the project repository or download a release where available.
- **Manage your account.** Sign in with a password, passkey, Google, or GitHub. Review connected accounts and sign out on all devices.
- **Publish and moderate.** The admin console manages articles, news, resources, and complaints. The optional [news workflow](.github/workflows/daily-news.yml) runs manually. New imported digests identify the source and distinguish AI summaries from publisher excerpts.

The interface supports English, Simplified Chinese, Traditional Chinese, Japanese, and German.

## Run locally

Use Git, Node.js 22.23.4 or later in the 22.x line, and npm 10 or later. The lockfile includes Wrangler. You can run the public pages with local storage and no Cloudflare login.

Run these commands in a **fresh checkout**. For an existing database, follow the [upgrade guide](docs/d1.md#upgrade-an-existing-database).

```sh
git clone https://github.com/AndrewWangDev/My_Personal_Blog.git
cd My_Personal_Blog
npm ci
cp wrangler.example.json wrangler.json
npx wrangler d1 execute DB --local --config wrangler.json --file=schema.sql
npx wrangler d1 execute DB --local --config wrangler.json --file=docs/d1-baseline.sql
npx wrangler d1 migrations list DB --local --config wrangler.json
```

Expect **No migrations to apply**. The schema includes the first seven migrations. The second SQL file records that baseline for Wrangler. If any of those migrations appear as pending, [check the database](docs/d1.md#verify-the-database) before proceeding.

```sh
npm run dev
```

Open [localhost:4321](http://localhost:4321/). The new database starts without articles. To see a post on the homepage and in [the local RSS feed](http://localhost:4321/rss.xml), run this once in a second terminal from the repository root.

```sh
npx wrangler d1 execute DB --local --config wrangler.json --command "INSERT INTO blog_posts (title, content) VALUES ('Hello, Astro', 'My first local article.');"
```

Refresh the page. RSS entries use the published site's canonical URLs.

## Configure integrations

Use [`.env.example`](.env.example) for public build settings and [`.dev.vars.example`](.dev.vars.example) for local Worker secrets. Put your values in `.env` and `.dev.vars` respectively. Set only the values you need, using development credentials. Restart the dev server after changes. Keep private keys out of `PUBLIC_*` variables.

| Feature | Configuration |
| --- | --- |
| Signed sessions | Generate a private `SESSION_SECRET` with at least 32 random bytes. D1 tracks revocations and account versions. The `SESSION` KV binding supports legacy sessions. |
| Password sign-in and registration | Configure Turnstile with `PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Registration codes also require `RESEND_API_KEY` and a verified [sender](src/pages/api/auth/send-code.ts). |
| Google and GitHub | Set `PUBLIC_GOOGLE_CLIENT_ID` for Google and `GITHUB_CLIENT_ID` plus `GITHUB_CLIENT_SECRET` for GitHub. Set the GitHub callback to `/api/auth/github` on your origin. |
| Manual news import | Set `SITE_URL` to the intended target and match `CRON_SECRET` on both sides. The [importer](scripts/fetch-daily-news.mjs) uses the public site by default. An optional `GEMINI_API_KEY` enables AI summaries. |

## Test and release

The [CI workflow](.github/workflows/ci.yml) builds the Worker and exercises account and bookmark flows against an isolated D1 database. Run the same checks in a clean checkout with `npm ci`, the example Wrangler configuration, and no provider credentials.

```sh
npm run build
npm run test:ci
npm audit --audit-level=high
npm run generate-types
npm run check
```

Open a pull request against `main` and keep the branch up to date. GitHub requires **Build & Static Type Check**. Deployment is a separate step.

For a Cloudflare deployment, configure the `DB` and `SESSION` bindings for your account and provision Worker secrets. Follow the [D1 setup, backup, and recovery guide](docs/d1.md) before switching traffic. Build the approved commit with your public settings and inspect the generated Worker configuration. If you host a fork, update the site URL, feed links, and email sender for your domain.

```sh
npm run build
npx wrangler deploy --config dist/server/wrangler.json --keep-vars --dry-run
```

Check the Worker name, routes, bindings, and the 15-minute retention schedule. After verifying CI for the release commit, run the deploy command without `--dry-run`. Verify the active version, homepage, and RSS feed.

[Contributing](.github/CONTRIBUTING.md) · [Report a security issue](.github/SECURITY.md) · [MIT license](LICENSE)
