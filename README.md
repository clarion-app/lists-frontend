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

The add, rename and remove endpoints refetch the list whether they succeed or fail, so the screen always shows the list as it is saved. `moveItem` instead writes its answer (the whole list in its new order) straight into the cached `getList(listId)`, so a long list is not read again after every move; only a failed move refetches. The cached `getLists` (all lists with their items) is not patched after a move and keeps the older item order until its next refetch; no screen of this package shows those items, but a caller that does must refetch after a move.

## Routes

- `/clarion-app/lists`: all lists (create, rename, clone, delete).
- `/clarion-app/lists/:id`: one list and its items.

## List screen

- Items are shown in the order the server sends; the screen never sorts them. The only exception is a move the person just made, shown at once before the server answers (see below).
- Adding, renaming and removing an item each send one request for that item only; the screen never re-sends the whole list.
- A blank name (`An item needs a name.`) or a name over 255 characters (`A name can be at most 255 characters.`, counted in characters, so an emoji counts as one) is refused on the screen without a request, shown under the input it concerns. The inputs have no length limit of their own, so a pasted name is never cut.
- When a change fails, one alert says `The item was not added.` / `…renamed.` / `…removed.` followed by the server's message or `The connection failed.`, and the list is fetched again. The host's error toast appears as well. If that fetch fails too, the alert still shows: with no answer from the server (connection down) the list last loaded stays on screen; when the server refuses it (the list was removed elsewhere) that list is no longer shown.

### Moving items

- Each item has two buttons, `↑` and `↓`, named for screen readers `Move <name> (<place> of <count>) up` and `… down` (for example `Move Milk (2 of 5) up`), so two items with the same name get different names. Each moves the item one place. The first item's Move up and the last item's Move down are disabled; a one-item list has both disabled. They are ordinary buttons, so Enter, Space and taps work. After a move, focus stays on the moved item's same button, or goes to its other button when that one is now disabled.
- An item can be dragged with a mouse onto another row: it takes that row's place. While dragging, the row under the pointer gets the class `is-drop-target-after` when the item comes from above (it will land just after that row) or `is-drop-target-before` when it comes from below (just before it). The screen draws that side itself, as a line along the row's bottom or top edge (an inline inset shadow, so nothing on the page moves), because the package ships no stylesheet; a host may style the classes further. Dropping an item on itself, outside the rows, or cancelling the drag with Escape changes nothing. There is no touch dragging; touch screens use the buttons.
- The row being renamed has no move buttons and cannot be dragged until the rename is saved or cancelled; every other row stays movable.
- A move is shown at once. Moves are sent one at a time, in the order made, each after the previous answer: `{ to: 'first' }` for the top, otherwise `{ after: <the item now just above> }`. When all are answered, the last answer is shown.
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
