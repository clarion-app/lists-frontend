# @clarion-app/lists-frontend

A frontend for managing lists (TODO lists, grocery lists, etc.) using React and Redux Toolkit Query. It talks to `clarion-app/lists-backend`.

## Installation

`@clarion-app/frontend-base` is not on the npm registry, so a plain `npm install` fails. Install with node 22's npm, linking the workspace copy:

```bash
npm install --no-save --legacy-peer-deps ../frontend-base
```

## Build and test

```bash
npm run build
npm test
```

The build writes to `dist/` and leaves out the tests and `src/testing/`. The tests (vitest, jsdom, Testing Library) render the manifest's routes and the List screen with a fake transport behind a mocked `createBaseQuery`.

## API

The `listsApi` slice (reducer path `listsApi`) talks to `/api/clarion-app/lists`:

- `getLists`: all lists with their items.
- `getList`: one list by id, its items in the server's order.
- `createList`: creates a list.
- `updateList`: saves a list whole (the Lists screen uses it to rename a list, name only).
- `deleteList`: removes a list.
- `cloneList`: clones a list.
- `addItem({ listId, name })`: `POST /lists/{listId}/items`, adds one item at the end.
- `renameItem({ listId, itemId, name })`: `PATCH /lists/{listId}/items/{itemId}`, renames one item.
- `removeItem({ listId, itemId })`: `DELETE /lists/{listId}/items/{itemId}`, removes one item.
- `moveItem({ listId, itemId, place })`: `POST /lists/{listId}/items/{itemId}/move` with `place` as the body: `{ to: 'first' }`, `{ to: 'last' }`, `{ before: id }` or `{ after: id }` (exported type `MovePlace`, hook `useMoveItemMutation`).
- `checkItem({ listId, itemId })`: `POST /lists/{listId}/items/{itemId}/check`, no body; checks one item off (hook `useCheckItemMutation`).
- `uncheckItem({ listId, itemId })`: `POST /lists/{listId}/items/{itemId}/uncheck`, no body (hook `useUncheckItemMutation`).
- `uncheckAll({ listId })`: `POST /lists/{listId}/uncheck-all`, no body; unchecks every checked item of the list (hook `useUncheckAllMutation`).

Types: each item (`ListItemType`) may carry `done` (whether it is checked off) and `done_at` (when, ISO 8601 UTC, or `null`); each list (`ListType`) may carry `progress` (`ListProgress`, `{ done, total }`). A server older than this version sends none of them; the screens then count from the items.

The add, rename and remove endpoints refetch the list whether they succeed or fail, so the screen always shows the list as it is saved. `moveItem`, `checkItem`, `uncheckItem` and `uncheckAll` instead write their answer (the whole list as saved) straight into the cached `getList(listId)` and, when the lists are cached, replace that list in the cached `getLists` too, so neither is read again after every change; only a failed change refetches. (Before this version `moveItem` patched only `getList`.)

Both screens read their data again each time they are opened (`refetchOnMountOrArgChange`), so they show check marks made on another node or tab.

## Routes

- `/clarion-app/lists`: all lists (create, rename, clone, delete), each with its progress beside its name (`3 of 8 done`, or `No items`).
- `/clarion-app/lists/:id`: one list and its items.

## List screen

- Items are shown in the order the server sends; the screen never sorts them. The only exception is a move the person just made, shown at once before the server answers (see below).
- Adding, renaming and removing an item each send one request for that item only; the screen never re-sends the whole list.
- A blank name (`An item needs a name.`) or a name over 255 characters (`A name can be at most 255 characters.`, counted in characters, so an emoji counts as one) is refused on the screen without a request, shown under the input it concerns. The inputs have no length limit of their own, so a pasted name is never cut.
- Under the title, the progress line says `<done> of <total> done` (for example `3 of 8 done`), or `No items` for an empty list. It counts the items as shown, so it changes the moment an item is checked or unchecked, and after an add or a removal once the list is read again.
- When a change fails, one alert says `The item was not added.` / `…renamed.` / `…removed.` followed by the server's message or `The connection failed.`, and the list is fetched again. The host's error toast appears as well. If that fetch fails too, the alert still shows: with no answer from the server (connection down) the list last loaded stays on screen; when the server refuses it (the list was removed elsewhere) that list is no longer shown.

### Checking items off

- Each item has a checkbox before its name, named for screen readers `<name> (<place> of <count>) done` (for example `Milk (2 of 5) done`), so two items with the same name get different names. It is a native checkbox: click, tap or Space checks or unchecks the item, and focus stays on it. It is never redrawn by a check or by starting or ending a rename, so the row being renamed keeps it.
- A checked item stays in its place. Its name is struck through and followed by `Done <date and time>` in the viewer's own time zone and language (`toLocaleString` with a medium date and a short time, in a `<time>` element whose `dateTime` is the saved ISO time). An item not done shows neither. An item the server answers as done with no time (a stored time it cannot read) is struck through with no time.
- A check is shown at once, with this browser's time until the server's answer gives the time it saved; an uncheck is shown at once too.
- **One change queue.** Checks, unchecks, Uncheck all and moves go into one queue and are sent one at a time, in the order made, each after the previous answer, so the saved state after the last one is the state the screen showed. When all are answered, the last answer is shown. A list read already under way when a change was answered may bring an older state; the screen ignores it, keeps the answered state, and reads the list once more.
- When a check, uncheck or Uncheck all fails, the changes not yet sent are dropped, the list is read again and shown as saved (with its progress), and one alert says `The item was not checked off.`, `The item was not unchecked.` or `The check marks were not cleared.`, followed by the server's message or `The connection failed.` (for example `The check marks were not cleared. The change could not be saved. Nothing was changed.`). It clears on the next successful change.

### Uncheck all

- The `Uncheck all` button, next to the progress, is disabled when no item shown is checked (an empty list included).
- It opens a question in the page (`role="alertdialog"`, named by its text): `Uncheck all items in "<list name>"? This clears <N> check marks.` (`1 check mark` for one), with the buttons `Uncheck all` and `Cancel`. Focus moves to `Cancel`. `<N>` counts the check marks shown when it opens; the server clears every item checked when the request runs, and its answer is then shown.
- `Cancel` or Escape closes it, sends nothing, changes nothing, and puts focus back on the `Uncheck all` button.
- Confirming closes it, shows every item unchecked and `0 of <count> done` at once, sends one `uncheck-all` request through the change queue, and puts focus on the progress line (the button is now disabled). After it, the Lists screen shows the new count at once, from the cached answer.

### Moving items

- Each item has two buttons, `↑` and `↓`, named for screen readers `Move <name> (<place> of <count>) up` and `… down` (for example `Move Milk (2 of 5) up`), so two items with the same name get different names. Each moves the item one place. The first item's Move up and the last item's Move down are disabled; a one-item list has both disabled. They are ordinary buttons, so Enter, Space and taps work. After a move, focus stays on the moved item's same button, or goes to its other button when that one is now disabled.
- An item can be dragged with a mouse onto another row: it takes that row's place. While dragging, the row under the pointer gets the class `is-drop-target-after` when the item comes from above (it will land just after that row) or `is-drop-target-before` when it comes from below (just before it). The screen draws that side itself, as a line along the row's bottom or top edge (an inline inset shadow, so nothing on the page moves), because the package ships no stylesheet; a host may style the classes further. Dropping an item on itself, outside the rows, or cancelling the drag with Escape changes nothing. There is no touch dragging; touch screens use the buttons.
- The row being renamed has no move buttons and cannot be dragged until the rename is saved or cancelled; every other row stays movable.
- A move is shown at once. Moves are sent through the same change queue as checks, one at a time, in the order made, each after the previous answer: `{ to: 'first' }` for the top, otherwise `{ after: <the item now just above> }`. When all are answered, the last answer is shown.
- A list fetch that was already under way when a move was answered (one started by a rename, say) may bring an older order; the screen ignores it, keeps the moved order, and fetches the list once more.
- When a move fails, the moves not yet sent are dropped, the list is fetched again and shown as saved, and one alert says `The item was not moved.` followed by the server's message (for example `The item was not moved. No item with this id in this list.`) or `The connection failed.`. It clears on the next successful change. The rules above for a fetch that fails too apply.

## Menu

- **List Manager**
  - **Lists**: `/clarion-app/lists`

## License

This project is licensed under the MIT License.

## Author

Tim Schwartz <tim@metaverse.systems>

## Repository

[GitHub Repository](https://github.com/clarion-app/lists-frontend)
