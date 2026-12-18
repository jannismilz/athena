# 9. Update the README for the release

## Goal

After `v2` merges into `main`, a stranger can set up Athena from the README alone. Today four places
describe the time before the merge, and the plan overview in `docs/plans/README.md` is out of date.

This plan covers the words. The look of the README, with logo, screenshots and diagram, belongs to
[plan 10](10-design-system.md).

## What is wrong today

| Place | Problem |
|---|---|
| Note under the table of links | Calls v1 "the Wiki.js version on `main`". After the merge `main` is v2 |
| Quickstart | `git checkout v2` |
| Deploy to a server, step 1 | `git clone -b v2` |
| v1 | No `v1` tag exists, though `docs/v2-plan.md` asked for one. After the merge only a commit hash finds v1 |
| Backups | One dump command and "run that from cron". No schedule, no retention, no restore check |
| Updating | Missing. Nothing says how to move a running server to a newer commit |
| Connect your AI | Does not say that `create_space("Secret")` can answer `secret-2`, which tells an AI that a hidden space with that name exists |
| `website/index.html` | Says nothing about names and permissions, code, diagrams, the table of contents or the palette |
| `docs/plans/README.md` | Says "Eight plans" and "Plans 7 and 8". Links plan 4 to `05-mermaid.md`. Spells lowlight as "lolight". The Needs column still uses the old numbers |

## Decisions

- The README describes `main` after the merge. It changes in the merge pull request, not before, so
  `v2` never tells readers to clone a branch that is about to go away.
- v1 gets the tag `v1` on the last v1 commit of `main`, `6720b94` today. The README links to it once.
- v1 and v2 can still run side by side. The compose project name `athena-v2` stays. The data lives in Docker volumes of that project.
- The README stays one file. No `docs/` site.
- Every command in the README is run once on a fresh machine before the merge. A command nobody ran
  does not go in.

## Steps

### 1. Tag v1

```bash
git tag -a v1 6720b94 -m "Athena v1, the Wiki.js version"
git push origin v1
```

Check first that `6720b94` is still the head of `origin/main`.

### 2. Branch names and the v1 note

- Quickstart: remove the `git checkout v2` line.
- Deploy: `git clone https://github.com/jannismilz/athena.git app`.
- Replace the note with:

  > **v2 starts empty.** Nothing migrates from v1, the Wiki.js version, which stays available as the
  > tag [`v1`](https://github.com/jannismilz/athena/tree/v1). v2 runs as the compose project
  > `athena-v2` with its own Docker volumes, so both can run on one server while you move over.

### 3. New section "Updating", after "Deploy to a server"

```bash
cd /athena/app
docker compose exec -T postgres pg_dump -U athena -Fc athena > ../athena-before-update.dump
git pull
docker compose up -d --build
docker compose logs -f wiki      # "migrated", then "listening"
```

Say three things below it. Migrations run by themselves at start. A migration never runs twice.
Going back to an older commit after a migration needs the dump, since nothing undoes a migration.

Add the link to the table at the top, under **Run it for real**.

### 4. Backups

Keep the dump and restore commands. Add:

- A cron line that runs the dump every night and keeps 14 days:

  ```cron
  15 3 * * *  cd /athena/app && docker compose exec -T postgres pg_dump -U athena -Fc athena > /athena/backups/athena-$(date +\%F).dump && find /athena/backups -name 'athena-*.dump' -mtime +14 -delete
  ```

- One sentence that the dumps must leave the server, with `rclone` or `restic` as examples.
- A restore check that takes two minutes. Restore the newest dump into a scratch database and count
  the pages:

  ```bash
  docker compose exec -T postgres createdb -U athena restore_check
  docker compose exec -T postgres pg_restore -U athena -d restore_check < /athena/backups/athena-2026-12-18.dump
  docker compose exec -T postgres psql -U athena -d restore_check -c 'SELECT count(*) FROM pages'
  docker compose exec -T postgres dropdb -U athena restore_check
  ```

Run all three once against the local `athena-v2` stack and paste what works. This is also the restore
test that phase 6 of `docs/v2-plan.md` asks for.

### 5. Permissions

In **Security**, extend the "Two limits remain" paragraph to three. The third limit is that a new
space gets a slug no other space has, so an AI that creates a space with the name of a hidden one sees
`secret-2` and can tell the name is taken.

If plan 7's follow-up fixes land first, describe the fixed behaviour instead.

### 6. Development

- Add the browser tests. `bun run e2e` needs Chromium's system libraries, installed once with
  `sudo bunx playwright install-deps chromium`.
- Add the container command from [plan 8](08-ci-green.md), step 4, for machines where that is not
  wanted.
- Say that `bun` may be missing from the `PATH` of non-interactive shells and lives in `~/.bun/bin`.

### 7. Website, `website/index.html`

- In the "What you actually get" section, add one entry for names and permissions with the example
  from the README. Read everything, write in Work, never see Private.
- In the "What it looks like day to day" section, mention code blocks, diagrams, the table of contents
  and the command palette in one entry. Keep it short. The README has the detail.
- Step 4 of the install list says "click Allow once". Change it to name the AI, choose its access, and
  click Allow.

Text only. The redesign of the website is plan 10, and it keeps this wording.

### 8. Plan overview, `docs/plans/README.md`

- "Ten plans". Plans 1 to 7 were written on 2026-12-17 against `f2f30fb`, plans 8 to 10 on 2026-12-18
  against `efaffb4`.
- Fix the link of plan 4 to `04-mermaid.md` and the spelling of lowlight.
- Needs column: plan 4 needs 3, plan 5 needs 3. The sentence below the table becomes "Plan 3 also
  rebuilds the print view, which 4 and 5 rely on. Plans 6 and 7 are independent of the others."
- Add a status column. Plans 1 to 7 are done, with their commits.

### 9. Read it as a stranger

On a machine or a VM without the repository, follow the README from the first line. Quickstart, connect
an AI, deploy behind a proxy, back up, restore, update. Write down every place you had to guess, and
fix the README there.

## Tests

- `grep -n "checkout v2\|-b v2\|on \`main\`" README.md website/index.html` finds nothing.
- Every link in the README table of links resolves to a heading. Check with
  `grep -o '(#[a-z-]*)' README.md | sort -u` against the headings.
- The compose job in CI still passes, since it uses `.env.example` as the README describes.
- The fresh-machine run of step 9 finishes without a guess.

## Done when

- The merge pull request contains the README, the website text and the plan overview.
- The tag `v1` exists on the remote.
- Someone other than the author has followed the Quickstart, or the author has on a clean VM.
