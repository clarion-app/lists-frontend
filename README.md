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

The three single-item endpoints refetch the list whether they succeed or fail, so the screen always shows the list as it is saved.

## Routes

- `/clarion-app/lists`: all lists (create, rename, clone, delete).
- `/clarion-app/lists/:id`: one list and its items.

## List screen

- Items are shown in the order the server sends; the screen never sorts them.
- Adding, renaming and removing an item each send one request for that item only; the screen never re-sends the whole list.
- A blank name (`An item needs a name.`) or a name over 255 characters (`A name can be at most 255 characters.`, counted in characters, so an emoji counts as one) is refused on the screen without a request, shown under the input it concerns. The inputs have no length limit of their own, so a pasted name is never cut.
- When a change fails, one alert says `The item was not added.` / `…renamed.` / `…removed.` followed by the server's message or `The connection failed.`, and the list is fetched again. The host's error toast appears as well. If that fetch fails too, the alert still shows: with no answer from the server (connection down) the list last loaded stays on screen; when the server refuses it (the list was removed elsewhere) that list is no longer shown.

## Menu

- **List Manager**
  - **Lists**: `/clarion-app/lists`

## License

This project is licensed under the MIT License.

## Author

Tim Schwartz <tim@metaverse.systems>

## Repository

[GitHub Repository](https://github.com/clarion-app/lists-frontend)
