# 8. Get CI green

## Goal

The `e2e` job passes on `v2`, and it keeps passing. Today it fails on `efaffb4`.

Two tests in `tests/e2e/diagram.e2e.ts` fail in GitHub Actions, on the first try and on the retry:

| Test | What goes wrong |
|---|---|
| `a syntax error shows the message and the source, and the page still saves` | The stored source is ` -->flowchart LR`. ArrowDown and End did not move the caret, so the typed text landed at the start of the source |
| `two diagrams on one page both appear` | Escape did not close the source. `.diagram-block.editing` stays at 1 |

Both tests click a diagram and press a key in the next line. In both, the key acts as if the click had
not finished its work.

## What is known

- Run 50172643514 on `56f6a53`, the Mermaid commit, passed both tests. Run 50181135484 on `efaffb4` fails
  them. The commits in between, `c9caaa4` and `c5573ad`, never ran in CI. A newer push cancelled them.
- `CodeBlock.tsx`, `DiagramBlock.tsx` and `Editor.tsx` are unchanged since `56f6a53`. What changed in
  `src/web` is the outline and the table of contents in `headings.ts`, the palette, `PageView.tsx` and
  `App.tsx`.
- In the Playwright container `mcr.microsoft.com/playwright:v1.66.0-noble` on this machine, the full
  suite passed twice, 42 of 42. The two tests passed six more times with `--cpus 0.6`.
- Chromium does not start on this machine outside the container.

So the failure depends on timing, and the cause is open. It is either a test that types too early or
an editor that loses the selection after a click. Find out which before changing anything. A longer
timeout hides the second case, and then a user who clicks a diagram and types at once hits the bug.

## Decisions

- Diagnose from a trace of the failing CI run, not from guesses. The config already records one with
  `trace: 'retain-on-failure'`, but CI throws it away.
- If the editor is at fault, fix the editor. The tests stay as strict as they are.
- If the test is at fault, wait for a state the user can see, such as the visible source. No
  `waitForTimeout`.
- `retries` stays at 1 in CI. A test that needs the retry counts as failing until its cause is known.
- Pushes to `v2` and `main` no longer cancel each other's runs, so every commit gets a result.

## Steps

### 1. Keep the evidence, `.github/workflows/ci.yml`

After the e2e step, add:

```yaml
      - name: keep traces of failed tests
        if: failure()
        uses: actions/upload-artifact@v5
        with:
          name: playwright-traces
          path: test-results/
          retention-days: 7
```

Pin the action to the major version the other actions in this file use.

Change the concurrency block so only pull requests cancel older runs:

```yaml
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

### 2. Find the commit

Push a branch for each of `c9caaa4` and `c5573ad` and let CI run them. Delete the branches afterwards.
The first red one names the change that exposed the problem. If both are green, run `efaffb4` again.
A pass there means the failure is intermittent, and step 3 still applies.

### 3. Read the trace

Download `playwright-traces` from the failing run and open it with `bunx playwright show-trace` in
the container. For the click and the two keys after it, note:

- which element has the focus when ArrowDown arrives
- where the ProseMirror selection is before and after each key
- whether a transaction runs between the click and the key, and what dispatched it

Things to check first, in this order:

1. `useHeadings` in `src/web/headings.ts` calls `refresh()` when its effect runs. The outline and
   every table of contents block mount it. Check whether a render it causes rebuilds the diagram's
   node view while the selection is inside.
2. The mousedown listener in `DiagramBlock.tsx` runs before ProseMirror's own handler. ProseMirror may
   set the selection again on mouseup, from the click position on the non-editable figure.
3. Showing the source moves the figure down. If mouseup lands on a different element than mousedown,
   the browser sends no click, and ProseMirror may read the selection from the DOM a moment later.

### 4. Reproduce it here

Run the two tests in the container with the CPU limit and a slowed network until one fails:

```bash
docker run --rm --cpus 0.3 --network host -v "$PWD":/work -w /work \
  -v ~/.bun/bin/bun:/usr/local/bin/bun:ro -e CI=1 \
  mcr.microsoft.com/playwright:v1.66.0-noble \
  bun x playwright test tests/e2e/diagram.e2e.ts -g "syntax error|two diagrams" --repeat-each=20
```

Work on a copy of the repository, since the run writes `dist/` and `test-results/`. If it never fails
here, the trace from step 3 is the only evidence, and the fix has to be checked in CI with
`--repeat-each`.

### 5. Fix

**If the editor loses the selection.** Fix it in `DiagramBlock.tsx`. The rule to keep is the one in
the file's comment. The source is open when the editor has the focus and the selection is inside the
block. After a click on the figure, the selection must be at `pos + 1` and must still be there after
mouseup. Add a browser test that clicks and types in one step, with no assertion in between.

**If the test types too early.** After `image.click()`, wait for the source before the first key:

```ts
await image.click()
await expect(page.locator('.diagram-block.editing pre')).toBeVisible()
```

Put this into a helper `openSource(page, image)` in `tests/e2e/diagram.e2e.ts` and use it in every
test that clicks a diagram and then presses a key. Check `code.e2e.ts` and `toc.e2e.ts` for the same
click-then-key pattern.

### 6. Prove it

Run the diagram tests 20 times in CI on the fix branch with a temporary
`--repeat-each=20 -g "syntax error|two diagrams"`. Remove the flag before merging.

## Tests

- The two failing tests pass 20 times in a row in CI.
- The full suite passes in CI without any test needing its retry. The `github` reporter marks a
  retried test as flaky in the run summary.
- If the editor was at fault, the new click-and-type test fails on `efaffb4` and passes on the fix.

## Done when

- The `ci` workflow is green on the head of `v2`.
- The commit message names the cause in one sentence.
- A failing e2e run leaves its traces as an artifact.
