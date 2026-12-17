# 6. Command palette

## Goal

⌘K / Ctrl+K opens one place to find pages and to do things: create a page or a space, go somewhere, act
on the open page.

## Decisions

- **The search dialog becomes the palette.** A second dialog with its own shortcut would mean deciding
  first whether you search or act. Typing `>` shows only commands.
- **Commands are data.** The page menu and the palette show the same list, so they cannot drift apart.
- **Pages come first.** Finding a page is the most common use, and Enter must keep doing that.
- **Creating comes last, and only when the search has finished.** Otherwise typing a name and pressing
  Enter quickly would create a page that already exists.

## Commands

| Group | Command | Shown |
|---|---|---|
| Create | New page in *Work* | there is a current space |
| | New subpage of *DNS* | a page is open |
| | New page in *Home* (each other space) | the query matches |
| | New space | always |
| Go to | Each space, Trash, Statistics, Settings | always |
| This page | History, Export PDF, Copy as Markdown, Move…, Move to trash | a page is open |
| Space | Rename *Work*…, Delete *Work*… | there is a current space |
| App | Theme: system / light / dark, Log out | always |

With text typed, *New page* and *New space* offer it as the name: *Create page "DNS setup" in Work*.

## Steps

### 1. The command type and registry

Create `src/web/commands.ts`:

```ts
export type Command = {
  id: string
  group: 'Create' | 'Go to' | 'This page' | 'Space' | 'App'
  title: string
  /** More words that find it: "pdf" for Export PDF. */
  keywords?: string
  danger?: boolean
  run: () => unknown
}
```

The open page registers its commands, because only `PageView` can save, move and copy what is on screen:

```ts
/** Offers the commands of the open page to the palette while the view is mounted. */
export function usePageCommands(commands: Command[]): void
export function pageCommands(): Command[]
```

Store a ref that is updated on every render, not the array from the first one. Otherwise the palette would
run old functions with an old title or address. On unmount, clear it only if it is still this view's,
since the next page may already have registered.

### 2. Shared actions

- Move `createSpace`, `renameSpace` and `deleteSpace` from `Sidebar.tsx` to `src/web/spaceActions.ts`, with
  what they need as arguments. The sidebar and the palette both use them.
- `createSpace(reload, name?)`: with a name, skip the prompt.
- `createPage(target, reload, title?)` in `PageTree.tsx`: without a title it stays *Untitled* with the
  title selected. With a title, do not set `freshPage`, and put the cursor into the text instead.
- A page created in another space than the one shown: after navigating, the sidebar follows the address as
  it does today. Check that the new page appears in the tree.
- If plan 5 has not moved the theme functions to `theme.ts` yet, do it here. `Settings` must show the right
  value after a change from the palette.
- Log out is a real form post to `/logout`. Create a form and submit it, as the settings page does.

### 3. The page menu from the same list

In `PageView.tsx`, build `const commands: Command[]` with the five page actions, pass it to
`usePageCommands`, and render the `Menu` by mapping over it. History and Export PDF keep saving first,
through `openView`.

`History` has no editor, so there the palette shows no page group. That is fine.

### 4. The palette

Rename `SearchDialog.tsx` to `Palette.tsx`. Split the parts:

- `paletteResults({ query, pages, hits, commands, searching })` in `src/web/palette.ts`: a pure function
  that returns the ordered entries with their group. All ordering rules live here and are unit tested.
- `Palette.tsx`: input, loading and drawing.

**Order**

| Query | Entries |
|---|---|
| empty | 8 recent pages, then the commands |
| `>` or `> text` | only matching commands, no text search |
| `text` | page titles, matching commands (at most 5), text hits, then *Create page "text"* and *Create space "text"* |

- Match commands when every typed word starts a word in the title or keywords: `new sp` finds *New space*.
  Ignore case and accents (`normalize('NFD')`, then remove the marks).
- Show the create entries when the query has at least 2 characters, the text search has finished or failed,
  and no page title equals the query.
- Trim the name and limit it to 200 characters, the server's limit for titles.

**Selection**

Text hits arrive after you start typing. Remember the selected entry by its **key**, not by its index, so a
late result does not move your selection to something else. A changed query selects the first entry.

**Running**

Close the palette first, then run the command. Commands such as *Move…* open their own dialog. Show errors
with `notify(errorText(error), { error: true })`, also for promises that reject.

**Look**

- Group headings with `role="presentation"`, dangerous commands in the critical color.
- Commands get no path line. Show the shortcut hint at the bottom: `>` for commands.
- Change the label to *Search or run a command*, and the sidebar button to *Search or command*. The browser
  tests find elements by name, so update them.

### 5. The shortcut

In `App.tsx`, ignore ⌘K while another dialog is open (`document.querySelector('dialog[open]')` that is not
the palette). Today it would open on top of a confirmation. Rename `openSearch` to `openPalette` in
`workspace.ts`.

### 6. README

**The wiki:** a *Command palette* entry.

## Tests

Unit tests for `paletteResults`:

- An empty query shows recent pages, then commands.
- `>` shows only commands. `>hist` finds History.
- A title that starts with the query comes before one that contains it, as today.
- A page found by title and text shows once.
- No create entry while searching, with one character, or when a page with that title exists.
- `uber` finds a command with `Über` in its title.
- With no spaces at all, *New space* is offered and *New page* is not.

Browser tests:

- Ctrl+K, type a page title, Enter: the page opens.
- Ctrl+K, type a new name, choose *Create page*: the page exists with that title in the current space.
- *New space* with a name creates it and opens it.
- On a page, *Copy as Markdown* and *Move to trash* (with its confirmation) work from the palette.
- Type text in the editor, then run *History* right away: the history contains that text.
- Ctrl+K during a confirmation does nothing.

## Done when

- [ ] Every command in the table works with the keyboard alone.
- [ ] The page menu and the palette come from the same list.
- [ ] `bun run check` and `bun run e2e` pass.

## Not included

Custom shortcuts, commands inside the editor (that is the slash menu), and undoing a command.
