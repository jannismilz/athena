# 15. Sharing a space, and reading without writing

Part 4 of 5 of [multi-user](README.md#multi-user). Needs plan 13. Browser only: the server routes exist.

## Goal

The owner of a space manages its members in a dialog. Someone who can only read a space gets a page
without the controls that would fail.

Today the app assumes you can do everything: every page opens in the editor, and every menu shows
rename, move and delete.

## Decisions

- **Not offering a control is a convenience. The server check is what protects.** A control that slips
  through shows the server's 403 message as a notification, as errors do today.
- **A read-only page uses the same editor with `editable: false`**, like `Print.tsx`. The blocks
  (code, diagrams, table of contents) already draw themselves for that case.
- **Members are picked from a list of all usernames.** An install has a handful of users, and typing a
  name you have to know exactly helps nobody.

## Steps

### 1. What the app knows

`api.ts` (browser): `Space` gets `level: 'read' | 'write'` and `owner: boolean` from `GET /api/spaces`.
Add the calls for members, leaving, handing over and `userNames`.

`workspace.ts`: add `canWrite: boolean` for the current space (`space?.level === 'write'`), next to
`user` from plan 12.

### 2. The space menu

`Sidebar.tsx`:

| Item | Shown to |
|---|---|
| New space… | Everyone |
| Members… | Everyone in the space. Only the owner can change anything in the dialog |
| Rename…, Delete… | The owner |
| Leave “…”… | Members who are not the owner. Asks first, then opens another space |

### 3. The members dialog

Create `src/web/MembersDialog.tsx`, built like `AiLoginDialog.tsx` on `Modal`:

- The owner on top, marked *Owner*.
- One row per member: name, a select with *Read* and *Read and write*, and **Remove**.
- **Add**: a select with the users who are not in the space yet, and a level, *Read* preselected.
- **Make owner** on a member's row, with a confirmation that says what changes: *ben can then manage
  this space. You keep write access.*
- Each change is saved at once and the list reloads. Errors show in the dialog, which stays open.
- For someone who is not the owner the dialog is a plain list.

After a transfer, reload the spaces: the current user's `owner` flag changed.

### 4. Reading without writing

When `canWrite` is false:

| Where | Change |
|---|---|
| `Editor.tsx` | An `editable` prop, passed to Tiptap. No slash menu, no drag handle, no paste or drop of files |
| `PageView.tsx` | The title is text, not an input. No saver (`saver.ts` is not started). The page menu keeps *History*, *Export PDF*, *Export Markdown* and *Copy as Markdown* and drops *Move*, *Delete* and the address change. A quiet *Read only* next to the save status |
| `History.tsx` | No **Restore** button |
| `PageTree.tsx` | No *New page* and *New subpage* buttons, no drag to reorder, no row menu entries that write |
| `Sidebar.tsx` | No **+** next to *Pages* |
| `palette.ts`, `commands.ts` | Commands that write are left out. Pass `canWrite` to `allCommands` and `pageCommands` |
| `MoveDialog.tsx` | Offers only spaces with `level === 'write'` as targets |
| `Trash.tsx` | **Restore** and **Delete** only on items in spaces you can write. Add `spaceId` to `TrashItem` on the server for this |

The palette's search and navigation stay as they are: the server already returns only what you can read.

### 5. Having no space at all

A new user owns nothing and is a member of nothing. `App.tsx` today takes `spaces[0]` and shows an empty
shell. Show a short start page: *You are not in a space yet. Create one, or ask the owner of a
space to add you*, with a **New space** button.

### 6. README

**Day to day**: sharing a space, the two levels, leaving, and handing a space over.

## Tests

Browser tests in `tests/e2e/sharing.e2e.ts`. The users are created in the test database before the run
(`createUser` in `tests/e2e/server.ts`: *anna*, *ben*), since the dashboard does not exist yet.

- *anna* creates a space and adds *ben* as *Read*. *ben* reloads and sees the space.
- As *ben*: the page shows, typing changes nothing, and there is no *New page*, no *Move* and no
  *Restore*. A direct `PUT /api/pages/:id` with his session answers 403.
- *anna* changes *ben* to *Read and write*. *ben* reloads and can edit. The history shows both names.
- *ben* leaves the space. It is gone from his switcher, and its address answers *not found*.
- *anna* makes *ben* the owner. *ben* sees *Rename*, and *anna* no longer does.
- A user without spaces gets the start page and can create one.
- Run the existing browser tests unchanged as the admin: nothing is different for an owner.

## Done when

- [ ] A space can be shared, changed, left and handed over using only the keyboard.
- [ ] A reader sees no control that would answer 403.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Seeing who else has a page open, live cursors, notifying a user that they were added, and requesting
access to a space.
