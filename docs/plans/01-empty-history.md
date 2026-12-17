# 1. No empty history records

## Problem

Some versions in the history show *No changes to the text.* There are three causes.

**A. You add something and remove it again.** Your edits merge into one version until you pause for ten
minutes (`MERGE_WINDOW`). The merge overwrites that version's text. If you end where you started, it
equals the version before it. Reproduced:

```
create Claude rev 1 "base"
edit   You    rev 3 "base"      ← empty
```

**B. A conflict, then "Keep mine".** The refused save is recorded with your text, then "Keep mine" saves
the same text as an edit. The history compares each version with the row below it, so it compares your
text with itself. Reproduced:

```
edit     Claude rev 2 "theirs"
conflict You    rev 2 "mine"
edit     You    rev 3 "mine"    ← looks empty, but it changed "theirs" to "mine"
```

**C. A new page without text.** Nothing is wrong there, only the message is misleading.

## Decisions

- **A** is fixed where it happens, when saving. Hiding the record in the browser would leave it in
  `get_page_history` for AIs.
- **B** is fixed in the comparison. The record is real and stays. A refused save never was the page's
  text, so it must not be the "before" of anything.
- An AI's changes are never merged or removed. If an AI adds something and then removes it, both
  versions stay, because each has a real diff.
- `pages.rev` still goes up. It protects against overwriting and must never go back.

## Steps

### 1. Drop a merged edit that changed nothing

`PageService.write` in `src/server/pages.ts`. Replace `if (merged.length) return` with:

```ts
if (merged.length) {
  // You ended where you started: a version without a change only clutters the history.
  await tx`
    DELETE FROM page_versions v
    WHERE v.id = ${merged[0]!.id} AND v.action = 'edit' AND EXISTS (
      SELECT 1 FROM (
        SELECT title, markdown FROM page_versions
        WHERE page_id = ${page.id} AND id < v.id AND action <> 'conflict'
        ORDER BY id DESC LIMIT 1
      ) before
      WHERE before.title = v.title AND before.markdown = v.markdown
    )
  `
  return
}
```

- It runs in the same transaction, under the existing page lock.
- `v.action = 'edit'` protects the `create` version, which your first edits merge into.
- A title change counts as a change.

### 2. Clean up existing records

Add a migration, `003_drop_empty_edits` or the next free number:

```sql
DELETE FROM page_versions USING (
  SELECT id, title, markdown,
         lag(title) OVER w AS old_title, lag(markdown) OVER w AS old_markdown
  FROM page_versions WHERE action <> 'conflict'
  WINDOW w AS (PARTITION BY page_id ORDER BY id)
) v
WHERE page_versions.id = v.id AND page_versions.action = 'edit'
  AND v.title = v.old_title AND v.markdown = v.old_markdown;
```

This deletes rows for good. It only touches edits whose title and text equal the version before, which
stays, so no text is lost. Take a `pg_dump` before deploying, as with any migration.

### 3. Compare with the right version

In `src/web/History.tsx`, `previous` is the next row in the list. Skip refused saves:

```ts
// A refused save never was the page's text, so nothing is compared with it.
const previous = index >= 0 ? versions!.slice(index + 1).find(v => v.action !== 'conflict') : undefined
```

A conflict record itself is then compared with the version that won, which shows what you lost.

### 4. Honest messages

Choose the text for an empty diff by case:

| Case | Text |
|---|---|
| `create` with no Markdown | Created as an empty page. |
| `restore`, compared with the version before | Same text as the version before. |
| Compared with the page now | This version is the same as the page now. (unchanged) |
| Anything else | No changes to the text. (unchanged) |

### 5. README

In **The wiki → History**, add: edits that cancel each other out leave no version.

## Tests

`src/server/pages.test.ts`, under `saving`:

- An AI creates a page, you add and then remove text: only `create` remains, and the page's `rev` is 3.
- The same with a title change and back.
- Your own new page, edited and emptied again: the `create` version stays.
- An edit that cancels out after an AI's edit: the AI's version stays and is the newest.
- After a dropped version, your next edit is recorded again.
- Conflict, then keep mine: both records stay.
- An AI that adds and removes text leaves both versions.

Migration test: insert rows with plain SQL after `testDatabase()` and run the migration's statement.
Export the SQL as a constant so the test runs the real one. Cover several no-op edits in a row, an edit
after a conflict, a title-only change and two pages.

Browser test: extend *an AI write during typing offers Keep mine and Load theirs*. After "Keep mine",
open the history. The newest version shows an added line and not *No changes to the text.*

## Done when

- [ ] Typing a word and deleting it leaves no record.
- [ ] Existing empty edits are gone after the migration.
- [ ] "Keep mine" shows what it replaced.
- [ ] `bun run check` and `bun run e2e` pass.

## Known limit

While you are still typing, a version can briefly exist and vanish again when you undo it. If the
history is open in another tab at that moment, opening the vanished version answers 404. Reloading the
history fixes it.
