import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Moving items on the List screen. Each item row has a Move up and a Move
 * down button named with the item's place, and can be dragged into another
 * row's slot. A move is shown at once, moves are sent one at a time in the
 * order made, and the server's answer becomes the shown list. A failed move
 * says so, drops the moves not yet sent and shows the list as saved.
 *
 * The real slice and the real component run through the manifest route; only
 * the transport under `createBaseQuery` is scripted. Replies can be held so
 * the screen is looked at before the server answers.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, connectionFailure, holdReply, type FakeReply, type FakeRequest, type HeldReply } from './testing/fakeBackend';
import { renderAtRoute } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');
const List = exportsOfIndex['List'] as React.ComponentType;

const PATH = '/clarion-app/lists/:id';
const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';
const LIST_URL = `/lists/${LIST_ID}`;
const ITEMS_URL = `/lists/${LIST_ID}/items`;
const MOVE_PATH = new RegExp(`^/lists/${LIST_ID}/items/[^/]+/move$`);

type Item = { id: string; name: string };
type Place = { to: 'first' | 'last' } | { before: string } | { after: string };

// Ids in neither name order nor screen order.
const MILK: Item = { id: 'c0000000-0000-4000-8000-000000000003', name: 'Milk' };
const EGGS: Item = { id: 'a0000000-0000-4000-8000-000000000001', name: 'Eggs' };
const BREAD: Item = { id: 'd0000000-0000-4000-8000-000000000004', name: 'Bread' };
const BUTTER: Item = { id: 'b0000000-0000-4000-8000-000000000002', name: 'Butter' };
const JAM: Item = { id: 'e0000000-0000-4000-8000-000000000005', name: 'Jam' };

const NOT_MOVED = 'The item was not moved.';

/** Every name a test may show, so a name that should be gone is still noticed. */
const KNOWN_NAMES = ['Milk', 'Eggs', 'Bread', 'Butter', 'Jam', 'Brown bread'];

/** The list the fake server holds; every answer is built from it at the time of the answer. */
let serverItems: Item[];

function listOf(items: Item[]) {
  return { id: LIST_ID, name: 'Groceries', items: items.map((i) => ({ ...i })) };
}

function serveList(): void {
  fakeBackend.on('GET', LIST_URL, () => ({ status: 200, data: listOf(serverItems) }));
}

function movedItemId(request: FakeRequest): string {
  return request.path.split('/')[4];
}

/** The server's move: the item put at the place the body names. */
function applyMove(items: Item[], itemId: string, place: Place): Item[] {
  const moved = items.find((i) => i.id === itemId);
  if (!moved) throw new Error(`no item ${itemId} on the fake server`);
  const others = items.filter((i) => i.id !== itemId);
  let k: number;
  if ('to' in place) k = place.to === 'first' ? 0 : others.length;
  else if ('before' in place) k = others.findIndex((i) => i.id === place.before);
  else k = others.findIndex((i) => i.id === place.after) + 1;
  if (k < 0) throw new Error('no neighbour on the fake server');
  return [...others.slice(0, k), moved, ...others.slice(k)];
}

function moveOnServer(request: FakeRequest): FakeReply {
  serverItems = applyMove(serverItems, movedItemId(request), request.body as Place);
  return { status: 200, data: listOf(serverItems) };
}

/** Moves answered at once by the fake server. */
function serveMoves(): void {
  fakeBackend.onPattern('POST', MOVE_PATH, moveOnServer);
}

/** Moves held until the test answers them, in the order they arrive. */
function holdMoves(): Array<{ request: FakeRequest; held: HeldReply }> {
  const pending: Array<{ request: FakeRequest; held: HeldReply }> = [];
  fakeBackend.onPattern('POST', MOVE_PATH, (request) => {
    const held = holdReply();
    pending.push({ request, held });
    return held.promise;
  });
  return pending;
}

async function renderList(firstName = 'Milk') {
  const user = userEvent.setup();
  const view = renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);
  await screen.findAllByText(firstName);
  return { user, ...view };
}

/** The item names on screen, in screen order. */
function shownNames(): string[] {
  const names = new Set([...KNOWN_NAMES, ...serverItems.map((i) => i.name)]);
  return screen
    .queryAllByText((_, element) => element !== null && element.children.length === 0 && names.has(element.textContent ?? ''))
    .map((e) => e.textContent ?? '');
}

function moveButton(name: string, place: number, count: number, direction: 'up' | 'down'): HTMLButtonElement {
  return screen.getByRole('button', { name: `Move ${name} (${place} of ${count}) ${direction}` }) as HTMLButtonElement;
}

function moveButtonsOf(name: string): HTMLElement[] {
  return screen.queryAllByRole('button', { name: new RegExp(`^Move ${name} \\(\\d+ of \\d+\\) (up|down)$`) });
}

/** The draggable row showing `name`. */
function row(name: string): HTMLElement {
  const text = screen.getByText(name, { selector: '*' });
  const draggable = text.closest('[draggable="true"]');
  expect(draggable, `the row of ${name} is draggable`).not.toBeNull();
  return draggable as HTMLElement;
}

/** The move requests sent, in order: the moved item's id and the body. */
function moves(): Array<{ itemId: string; body: unknown }> {
  return fakeBackend.requests
    .filter((r) => r.method === 'POST' && MOVE_PATH.test(r.path))
    .map((r) => ({ itemId: movedItemId(r), body: r.body }));
}

function writes() {
  return fakeBackend.writes().map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

function getCount(): number {
  return fakeBackend.calls('GET', LIST_URL).length;
}

function alertTexts(): string[] {
  return screen.queryAllByRole('alert').map((a) => a.textContent ?? '');
}

/** Let the slice and the component finish what they started. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

/** A stand-in for the browser's DataTransfer (jsdom has none) that records what was set. */
function dataTransfer() {
  const data: Record<string, string> = {};
  const set: Array<[string, string]> = [];
  return {
    set,
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    types: [] as string[],
    setData(type: string, value: string) {
      set.push([type, value]);
      data[type] = value;
    },
    getData(type: string) {
      return data[type] ?? '';
    },
    clearData() {},
    setDragImage() {},
  };
}

function dropTargets(): { before: HTMLElement[]; after: HTMLElement[] } {
  return {
    before: Array.from(document.querySelectorAll<HTMLElement>('.is-drop-target-before')),
    after: Array.from(document.querySelectorAll<HTMLElement>('.is-drop-target-after')),
  };
}

/**
 * The line a row shows as the drop indicator, read from its rendered style: a
 * line along its top edge ('above'), along its bottom edge ('below'), or none.
 * The class alone is not seen in a browser unless a stylesheet styles it, and
 * this package ships none.
 */
function indicatorLine(element: HTMLElement): 'above' | 'below' | null {
  const shadow = getComputedStyle(element).boxShadow;
  const match = /inset\s+0(?:px)?\s+(-?\d+)px/.exec(shadow ?? '');
  if (!match) return null;
  const y = Number(match[1]);
  if (y > 0) return 'above';
  if (y < 0) return 'below';
  return null;
}

async function tabTo(user: ReturnType<typeof userEvent.setup>, target: HTMLElement): Promise<void> {
  for (let i = 0; i < 60 && document.activeElement !== target; i++) {
    await user.tab();
  }
  expect(document.activeElement, 'the control is reached with Tab').toBe(target);
}

describe('List screen: moving items', () => {
  beforeEach(() => {
    fakeBackend.reset();
    serverItems = [MILK, EGGS, BREAD];
    serveList();
  });

  afterEach(() => {
    // A move is never sent as a whole-list save.
    expect(fakeBackend.calls('PUT', LIST_URL)).toHaveLength(0);
  });

  // -----------------------------------------------------------------
  // the controls and their names
  // -----------------------------------------------------------------

  it('gives every item a Move up and a Move down button named with its place, and disables them at the ends', async () => {
    await renderList();

    expect(moveButton('Milk', 1, 3, 'up')).toBeDisabled();
    expect(moveButton('Milk', 1, 3, 'down')).toBeEnabled();
    expect(moveButton('Eggs', 2, 3, 'up')).toBeEnabled();
    expect(moveButton('Eggs', 2, 3, 'down')).toBeEnabled();
    expect(moveButton('Bread', 3, 3, 'up')).toBeEnabled();
    expect(moveButton('Bread', 3, 3, 'down')).toBeDisabled();
    for (const name of ['Milk', 'Eggs', 'Bread']) {
      expect(moveButtonsOf(name), `${name} has exactly two move controls`).toHaveLength(2);
      for (const button of moveButtonsOf(name)) {
        expect(button).toHaveAttribute('type', 'button');
      }
    }
  });

  it('disables both move buttons of a one-item list', async () => {
    serverItems = [MILK];
    await renderList();

    expect(moveButton('Milk', 1, 1, 'up')).toBeDisabled();
    expect(moveButton('Milk', 1, 1, 'down')).toBeDisabled();
  });

  it('gives two items with the same name different button names, which follow the items when they move', async () => {
    const otherMilk: Item = { id: 'f0000000-0000-4000-8000-000000000006', name: 'Milk' };
    serverItems = [MILK, EGGS, otherMilk];
    serveMoves();
    const { user } = await renderList();

    expect(moveButton('Milk', 1, 3, 'down')).not.toBe(moveButton('Milk', 3, 3, 'down'));

    await user.click(moveButton('Milk', 1, 3, 'down'));
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(moves()[0]).toEqual({ itemId: MILK.id, body: { after: EGGS.id } });
    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Milk', 'Milk']));
    await settle();

    // The first Milk is now second; the button named for the third place belongs to the other Milk.
    await user.click(moveButton('Milk', 3, 3, 'up'));
    await waitFor(() => expect(moves()).toHaveLength(2));
    expect(moves()[1]).toEqual({ itemId: otherMilk.id, body: { after: EGGS.id } });
  });

  it('shows no move controls on the row being renamed and keeps them on every other row', async () => {
    const { user } = await renderList();

    await user.click(screen.getAllByRole('button', { name: 'Edit' })[1]);

    expect(moveButtonsOf('Eggs')).toHaveLength(0);
    const editor = screen.getByDisplayValue('Eggs');
    expect(editor.closest('[draggable="true"]'), 'the row being renamed is not draggable').toBeNull();
    expect(moveButton('Milk', 1, 3, 'down')).toBeEnabled();
    expect(moveButton('Bread', 3, 3, 'up')).toBeEnabled();
    expect(row('Milk')).toBeInTheDocument();
    expect(row('Bread')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(moveButtonsOf('Eggs')).toHaveLength(2);
    expect(row('Eggs')).toBeInTheDocument();
  });

  // -----------------------------------------------------------------
  // Move up and Move down
  // -----------------------------------------------------------------

  it('Move up then Move down each send one move with the place the person saw', async () => {
    serveMoves();
    const { user } = await renderList();

    await user.click(moveButton('Bread', 3, 3, 'up'));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()).toEqual([{ method: 'POST', path: `${ITEMS_URL}/${BREAD.id}/move`, body: { after: MILK.id } }]);
    await settle();

    await user.click(moveButton('Milk', 1, 3, 'down'));
    await waitFor(() => expect(shownNames()).toEqual(['Bread', 'Milk', 'Eggs']));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]).toEqual({ method: 'POST', path: `${ITEMS_URL}/${MILK.id}/move`, body: { after: BREAD.id } });
    await settle();

    expect(writes()).toHaveLength(2);
    expect(shownNames()).toEqual(['Bread', 'Milk', 'Eggs']);
  });

  it('sends {to: "first"} for a move to the top', async () => {
    serveMoves();
    const { user } = await renderList();

    await user.click(moveButton('Eggs', 2, 3, 'up'));

    await waitFor(() => expect(moves()).toEqual([{ itemId: EGGS.id, body: { to: 'first' } }]));
    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Milk', 'Bread']));
  });

  // -----------------------------------------------------------------
  // keyboard and focus
  // -----------------------------------------------------------------

  it('moves an item down with Enter and Space and keeps focus on its Move down control, then on Move up at the end', async () => {
    serveMoves();
    const { user } = await renderList();

    await tabTo(user, moveButton('Milk', 1, 3, 'down'));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Milk', 'Bread']));
    await settle();
    expect(moves()).toEqual([{ itemId: MILK.id, body: { after: EGGS.id } }]);
    expect(document.activeElement).toBe(moveButton('Milk', 2, 3, 'down'));

    await user.keyboard(' ');
    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Bread', 'Milk']));
    await settle();
    expect(moves()[1]).toEqual({ itemId: MILK.id, body: { after: BREAD.id } });
    expect(moveButton('Milk', 3, 3, 'down')).toBeDisabled();
    expect(document.activeElement).toBe(moveButton('Milk', 3, 3, 'up'));
  });

  it('moves an item up with Enter and Space and keeps focus on its Move up control, then on Move down at the start', async () => {
    serveMoves();
    const { user } = await renderList();

    await tabTo(user, moveButton('Bread', 3, 3, 'up'));

    await user.keyboard('{Enter}');
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']));
    await settle();
    expect(moves()).toEqual([{ itemId: BREAD.id, body: { after: MILK.id } }]);
    expect(document.activeElement).toBe(moveButton('Bread', 2, 3, 'up'));

    await user.keyboard(' ');
    await waitFor(() => expect(shownNames()).toEqual(['Bread', 'Milk', 'Eggs']));
    await settle();
    expect(moves()[1]).toEqual({ itemId: BREAD.id, body: { to: 'first' } });
    expect(moveButton('Bread', 1, 3, 'up')).toBeDisabled();
    expect(document.activeElement).toBe(moveButton('Bread', 1, 3, 'down'));
  });

  // -----------------------------------------------------------------
  // dragging
  // -----------------------------------------------------------------

  it('drags an item from below into a row slot: the target shows the line above it and the item lands before it', async () => {
    serverItems = [MILK, EGGS, BREAD, BUTTER];
    serveMoves();
    await renderList();
    const dt = dataTransfer();

    fireEvent.dragStart(row('Butter'), { dataTransfer: dt });
    expect(dt.set).toContainEqual(['text/plain', BUTTER.id]);

    const allowed = fireEvent.dragOver(row('Eggs'), { dataTransfer: dt });
    expect(allowed, 'dragover on another row prevents the default, so a drop is allowed').toBe(false);
    expect(row('Eggs')).toHaveClass('is-drop-target-before');
    expect(row('Eggs')).not.toHaveClass('is-drop-target-after');

    fireEvent.drop(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragEnd(row('Butter'), { dataTransfer: dt });

    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Butter', 'Eggs', 'Bread']));
    await settle();
    expect(moves()).toEqual([{ itemId: BUTTER.id, body: { after: MILK.id } }]);
    expect(shownNames()).toEqual(['Milk', 'Butter', 'Eggs', 'Bread']);
    expect(dropTargets()).toEqual({ before: [], after: [] });
  });

  it('drags an item from above into a row slot: the target shows the line under it and the item lands after it', async () => {
    serveMoves();
    await renderList();
    const dt = dataTransfer();

    fireEvent.dragStart(row('Milk'), { dataTransfer: dt });
    expect(fireEvent.dragOver(row('Bread'), { dataTransfer: dt })).toBe(false);
    expect(row('Bread')).toHaveClass('is-drop-target-after');
    expect(row('Bread')).not.toHaveClass('is-drop-target-before');

    fireEvent.drop(row('Bread'), { dataTransfer: dt });
    fireEvent.dragEnd(row('Milk'), { dataTransfer: dt });

    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Bread', 'Milk']));
    await settle();
    expect(moves()).toEqual([{ itemId: MILK.id, body: { after: BREAD.id } }]);
    expect(dropTargets()).toEqual({ before: [], after: [] });
  });

  it('shows a visible line on the side the dragged item will land, and only while dragging over that row', async () => {
    serverItems = [MILK, EGGS, BREAD, BUTTER];
    serveMoves();
    await renderList();
    const dt = dataTransfer();
    const lines = () => ['Milk', 'Eggs', 'Bread', 'Butter'].map((name) => indicatorLine(row(name)));

    expect(lines()).toEqual([null, null, null, null]);

    // Eggs dragged: over Butter (below it) it lands after Butter, a line under Butter.
    fireEvent.dragStart(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragOver(row('Eggs'), { dataTransfer: dt });
    expect(lines()).toEqual([null, null, null, null]);
    fireEvent.dragOver(row('Butter'), { dataTransfer: dt });
    expect(lines()).toEqual([null, null, null, 'below']);

    // Over Milk (above it) it lands before Milk, a line above Milk.
    fireEvent.dragOver(row('Milk'), { dataTransfer: dt });
    expect(lines()).toEqual(['above', null, null, null]);

    fireEvent.dragEnd(row('Eggs'), { dataTransfer: dt });
    expect(lines()).toEqual([null, null, null, null]);
    await settle();
    expect(writes()).toEqual([]);
  });

  it('marks only the row under the dragged item, never the dragged row itself', async () => {
    serveMoves();
    await renderList();
    const dt = dataTransfer();

    fireEvent.dragStart(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragOver(row('Eggs'), { dataTransfer: dt });
    expect(dropTargets()).toEqual({ before: [], after: [] });

    fireEvent.dragOver(row('Milk'), { dataTransfer: dt });
    expect(dropTargets()).toEqual({ before: [row('Milk')], after: [] });

    fireEvent.dragOver(row('Bread'), { dataTransfer: dt });
    expect(dropTargets()).toEqual({ before: [], after: [row('Bread')] });

    fireEvent.dragEnd(row('Eggs'), { dataTransfer: dt });
  });

  it('a drop on the dragged row itself sends nothing, changes nothing and clears the target', async () => {
    serveMoves();
    await renderList();
    const dt = dataTransfer();

    fireEvent.dragStart(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragOver(row('Bread'), { dataTransfer: dt });
    fireEvent.dragOver(row('Eggs'), { dataTransfer: dt });
    fireEvent.drop(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragEnd(row('Eggs'), { dataTransfer: dt });
    await settle();

    expect(writes()).toEqual([]);
    expect(shownNames()).toEqual(['Milk', 'Eggs', 'Bread']);
    expect(dropTargets()).toEqual({ before: [], after: [] });
  });

  it('a drag that ends without a drop sends nothing, changes nothing and clears the target', async () => {
    serveMoves();
    await renderList();
    const dt = dataTransfer();

    fireEvent.dragStart(row('Milk'), { dataTransfer: dt });
    fireEvent.dragOver(row('Bread'), { dataTransfer: dt });
    expect(row('Bread')).toHaveClass('is-drop-target-after');
    fireEvent.dragEnd(row('Milk'), { dataTransfer: dt });
    await settle();

    expect(writes()).toEqual([]);
    expect(shownNames()).toEqual(['Milk', 'Eggs', 'Bread']);
    expect(dropTargets()).toEqual({ before: [], after: [] });
  });

  // -----------------------------------------------------------------
  // at once, one at a time, in order
  // -----------------------------------------------------------------

  it('shows the new order before the server answers', async () => {
    const pending = holdMoves();
    const { user } = await renderList();

    await user.click(moveButton('Bread', 3, 3, 'up'));

    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].held.resolved).toBe(false);
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']);

    pending[0].held.resolve(moveOnServer(pending[0].request));
    await settle();
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']);
    expect(moves()).toHaveLength(1);
  });

  it('sends three quick moves one at a time in the order made and then shows the last answer', async () => {
    serverItems = [MILK, EGGS, BREAD, BUTTER];
    const pending = holdMoves();
    const { user } = await renderList();

    await user.click(moveButton('Milk', 1, 4, 'down'));
    expect(shownNames()).toEqual(['Eggs', 'Milk', 'Bread', 'Butter']);
    await user.click(moveButton('Milk', 2, 4, 'down'));
    expect(shownNames()).toEqual(['Eggs', 'Bread', 'Milk', 'Butter']);
    await user.click(moveButton('Milk', 3, 4, 'down'));
    expect(shownNames()).toEqual(['Eggs', 'Bread', 'Butter', 'Milk']);
    await settle();

    // Only the first is sent until it is answered.
    expect(moves()).toEqual([{ itemId: MILK.id, body: { after: EGGS.id } }]);

    pending[0].held.resolve(moveOnServer(pending[0].request));
    await waitFor(() => expect(moves()).toHaveLength(2));
    await settle();
    expect(moves()).toHaveLength(2);
    expect(moves()[1]).toEqual({ itemId: MILK.id, body: { after: BREAD.id } });
    expect(shownNames(), 'an earlier answer does not undo the later moves on screen').toEqual(['Eggs', 'Bread', 'Butter', 'Milk']);

    pending[1].held.resolve(moveOnServer(pending[1].request));
    await waitFor(() => expect(moves()).toHaveLength(3));
    await settle();
    expect(moves()).toHaveLength(3);
    expect(moves()[2]).toEqual({ itemId: MILK.id, body: { after: BUTTER.id } });
    expect(shownNames()).toEqual(['Eggs', 'Bread', 'Butter', 'Milk']);

    // The last answer also holds an item added elsewhere, first: the screen shows that answer.
    moveOnServer(pending[2].request);
    serverItems = [JAM, ...serverItems];
    pending[2].held.resolve({ status: 200, data: listOf(serverItems) });
    await waitFor(() => expect(shownNames()).toEqual(['Jam', 'Eggs', 'Bread', 'Butter', 'Milk']));
    await settle();
    expect(moves()).toHaveLength(3);
    expect(getCount()).toBe(1);
  });

  it('does not let a refetch started before a move bring back the older order, and fetches once more', async () => {
    const { user } = await renderList();
    const heldGets: Array<{ held: HeldReply; answer: Item[] }> = [];
    fakeBackend.on('GET', LIST_URL, () => {
      const held = holdReply();
      heldGets.push({ held, answer: serverItems.map((i) => ({ ...i })) });
      return held.promise;
    });
    fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, (request) => {
      const name = (request.body as { name: string }).name;
      serverItems = serverItems.map((i) => (i.id === BREAD.id ? { ...i, name } : i));
      return { status: 200, data: { ...BREAD, name } };
    });
    serveMoves();

    // A rename makes the screen fetch the list again; that answer is held.
    await user.click(screen.getAllByRole('button', { name: 'Edit' })[2]);
    const renameInput = screen.getByDisplayValue('Bread');
    await user.clear(renameInput);
    await user.type(renameInput, 'Brown bread');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(heldGets).toHaveLength(1));
    expect(heldGets[0].answer.map((i) => i.name)).toEqual(['Milk', 'Eggs', 'Brown bread']);

    // A move is made and answered while that refetch is still unanswered.
    await user.click(moveButton('Eggs', 2, 3, 'up'));
    await waitFor(() => expect(moves()).toEqual([{ itemId: EGGS.id, body: { to: 'first' } }]));
    await settle();
    expect(serverItems.map((i) => i.name)).toEqual(['Eggs', 'Milk', 'Brown bread']);

    // The older refetch now answers with the order from before the move.
    heldGets[0].held.resolve({ status: 200, data: listOf(heldGets[0].answer) });
    await settle();
    expect(shownNames()[0], 'the older order does not come back').toBe('Eggs');
    expect(shownNames()).not.toEqual(['Milk', 'Eggs', 'Brown bread']);

    // Exactly one further fetch follows, and its answer is shown.
    await waitFor(() => expect(heldGets).toHaveLength(2));
    expect(shownNames()).not.toEqual(['Milk', 'Eggs', 'Brown bread']);
    serverItems = [JAM, ...serverItems];
    heldGets[1].held.resolve({ status: 200, data: listOf(serverItems) });
    await waitFor(() => expect(shownNames()).toEqual(['Jam', 'Eggs', 'Milk', 'Brown bread']));
    await settle();
    expect(heldGets).toHaveLength(2);
    expect(getCount()).toBe(3);
  });

  it('in a 500-item list, dragging the last item onto the first row shows it first at once with one request', { timeout: 30000 }, async () => {
    serverItems = Array.from({ length: 500 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: `Item ${i + 1}`,
    }));
    const pending = holdMoves();
    renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);
    await screen.findByText('Item 500');
    const dt = dataTransfer();

    fireEvent.dragStart(row('Item 500'), { dataTransfer: dt });
    fireEvent.dragOver(row('Item 1'), { dataTransfer: dt });
    fireEvent.drop(row('Item 1'), { dataTransfer: dt });
    fireEvent.dragEnd(row('Item 500'), { dataTransfer: dt });

    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].held.resolved).toBe(false);
    const shown = Array.from(document.querySelectorAll('[draggable="true"]')).map(
      (r) =>
        Array.from(r.querySelectorAll('*')).find((e) => e.children.length === 0 && /^Item \d+$/.test(e.textContent ?? ''))
          ?.textContent,
    );
    expect(shown).toHaveLength(500);
    expect(shown.slice(0, 3)).toEqual(['Item 500', 'Item 1', 'Item 2']);
    expect(shown[499]).toBe('Item 499');
    expect(moves()).toEqual([{ itemId: serverItems[499].id, body: { to: 'first' } }]);

    pending[0].held.resolve(moveOnServer(pending[0].request));
    await settle();
    expect(moves()).toHaveLength(1);
  });

  it('puts an item added after moves at the end, as the server answers', async () => {
    serveMoves();
    fakeBackend.on('POST', ITEMS_URL, (request) => {
      const created = { id: JAM.id, name: (request.body as { name: string }).name };
      serverItems = [...serverItems, created];
      return { status: 201, data: created };
    });
    const { user } = await renderList();

    await user.click(moveButton('Bread', 3, 3, 'up'));
    await waitFor(() => expect(moves()).toHaveLength(1));
    await settle();
    await user.type(screen.getByPlaceholderText('New item name'), 'Jam');
    await user.click(screen.getByRole('button', { name: 'Add Item' }));

    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs', 'Jam']));
    expect(writes().map((w) => w.method)).toEqual(['POST', 'POST']);
    expect(moveButton('Jam', 4, 4, 'down')).toBeDisabled();
  });

  // -----------------------------------------------------------------
  // failure: said, undone, the moves not yet sent dropped
  // -----------------------------------------------------------------

  it('a move that gets no answer says so and shows the list as saved', async () => {
    fakeBackend.onPattern('POST', MOVE_PATH, () => {
      // Changed elsewhere meanwhile, so the refetch shows.
      serverItems = [EGGS, MILK, BREAD];
      return connectionFailure();
    });
    const { user } = await renderList();
    const getsBefore = getCount();

    await user.click(moveButton('Bread', 3, 3, 'up'));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_MOVED} The connection failed.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Eggs', 'Milk', 'Bread']));
    expect(getCount()).toBe(getsBefore + 1);
    expect(moves()).toHaveLength(1);
  });

  it('a move of an item removed elsewhere says so and the item is gone', async () => {
    fakeBackend.onPattern('POST', MOVE_PATH, () => {
      serverItems = [MILK, EGGS];
      return { status: 404, data: { message: 'No item with this id in this list.' } };
    });
    const { user } = await renderList();

    await user.click(moveButton('Bread', 3, 3, 'up'));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_MOVED} No item with this id in this list.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Eggs']));
    expect(screen.queryByText('Bread')).not.toBeInTheDocument();
  });

  it('a move next to an item removed elsewhere says so and puts the moved item back in its saved place', async () => {
    fakeBackend.onPattern('POST', MOVE_PATH, () => {
      serverItems = [MILK, BREAD];
      return { status: 404, data: { message: 'The item to move next to is not in this list.' } };
    });
    const { user } = await renderList();

    await user.click(moveButton('Milk', 1, 3, 'down'));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_MOVED} The item to move next to is not in this list.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread']));
    expect(moves()).toEqual([{ itemId: MILK.id, body: { after: EGGS.id } }]);
  });

  it('drops the moves not yet sent when the first one fails, and the next move works and clears the alert', async () => {
    serverItems = [MILK, EGGS, BREAD, BUTTER];
    const pending = holdMoves();
    const { user } = await renderList();

    await user.click(moveButton('Milk', 1, 4, 'down'));
    await user.click(moveButton('Milk', 2, 4, 'down'));
    await user.click(moveButton('Milk', 3, 4, 'down'));
    expect(shownNames()).toEqual(['Eggs', 'Bread', 'Butter', 'Milk']);
    await waitFor(() => expect(pending).toHaveLength(1));

    pending[0].held.resolve({ status: 404, data: { message: 'No item with this id in this list.' } });

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_MOVED} No item with this id in this list.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Eggs', 'Bread', 'Butter']));
    await settle();
    expect(moves(), 'the two moves not yet sent are never sent').toHaveLength(1);
    expect(serverItems).toEqual([MILK, EGGS, BREAD, BUTTER]);

    await user.click(moveButton('Butter', 4, 4, 'up'));
    await waitFor(() => expect(moves()).toHaveLength(2));
    expect(moves()[1]).toEqual({ itemId: BUTTER.id, body: { after: EGGS.id } });
    pending[1].held.resolve(moveOnServer(pending[1].request));
    await waitFor(() => expect(alertTexts()).toEqual([]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Eggs', 'Butter', 'Bread']));
  });

  it('when the refetch after a failed move gets no answer either, says so and keeps showing the list as last saved', async () => {
    const { user } = await renderList();
    fakeBackend.onPattern('POST', MOVE_PATH, connectionFailure());
    fakeBackend.on('GET', LIST_URL, connectionFailure());
    const getsBefore = getCount();

    await user.click(moveButton('Bread', 3, 3, 'up'));

    await waitFor(() => expect(getCount()).toBeGreaterThan(getsBefore));
    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_MOVED} The connection failed.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Eggs', 'Bread']));
    expect(moveButton('Bread', 3, 3, 'up')).toBeEnabled();
  });

  it('when the list was removed elsewhere, says the move was not saved and no longer shows the list', async () => {
    const { user } = await renderList();
    const gone = { status: 404, data: { message: 'No list with this id.' } };
    fakeBackend.onPattern('POST', MOVE_PATH, gone);
    fakeBackend.on('GET', LIST_URL, gone);

    await user.click(moveButton('Bread', 3, 3, 'up'));

    await waitFor(() => expect(screen.queryByText('Milk')).not.toBeInTheDocument());
    expect(alertTexts()).toEqual([`${NOT_MOVED} No list with this id.`]);
  });

  // -----------------------------------------------------------------
  // a browser-like sequence: a drag, then key presses, replies held
  // -----------------------------------------------------------------

  it('a drag followed by key presses on Move up, with every reply held, shows each move at once, sends them one at a time in order and keeps focus', async () => {
    serverItems = [MILK, EGGS, BREAD, BUTTER];
    const pending = holdMoves();
    const { user } = await renderList();
    const dt = dataTransfer();

    fireEvent.mouseDown(row('Butter'));
    fireEvent.dragStart(row('Butter'), { dataTransfer: dt });
    fireEvent.dragOver(row('Butter'), { dataTransfer: dt });
    fireEvent.dragEnter(row('Bread'), { dataTransfer: dt });
    fireEvent.dragOver(row('Bread'), { dataTransfer: dt });
    fireEvent.dragLeave(row('Bread'), { dataTransfer: dt });
    fireEvent.dragEnter(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragOver(row('Eggs'), { dataTransfer: dt });
    expect(row('Eggs')).toHaveClass('is-drop-target-before');
    fireEvent.drop(row('Eggs'), { dataTransfer: dt });
    fireEvent.dragEnd(row('Butter'), { dataTransfer: dt });
    expect(shownNames()).toEqual(['Milk', 'Butter', 'Eggs', 'Bread']);
    expect(dropTargets()).toEqual({ before: [], after: [] });

    await tabTo(user, moveButton('Bread', 4, 4, 'up'));
    await user.keyboard('{Enter}');
    expect(shownNames()).toEqual(['Milk', 'Butter', 'Bread', 'Eggs']);
    expect(document.activeElement).toBe(moveButton('Bread', 3, 4, 'up'));
    await user.keyboard('{Enter}');
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Butter', 'Eggs']);
    expect(document.activeElement).toBe(moveButton('Bread', 2, 4, 'up'));
    // At the top its Move up is disabled, so focus goes to its Move down.
    await user.keyboard('{Enter}');
    expect(shownNames()).toEqual(['Bread', 'Milk', 'Butter', 'Eggs']);
    expect(moveButton('Bread', 1, 4, 'up')).toBeDisabled();
    expect(document.activeElement).toBe(moveButton('Bread', 1, 4, 'down'));
    await settle();
    expect(moves()).toEqual([{ itemId: BUTTER.id, body: { after: MILK.id } }]);

    const expectedBodies = [
      { itemId: BREAD.id, body: { after: BUTTER.id } },
      { itemId: BREAD.id, body: { after: MILK.id } },
      { itemId: BREAD.id, body: { to: 'first' } },
    ];
    for (let i = 0; i < expectedBodies.length; i++) {
      pending[i].held.resolve(moveOnServer(pending[i].request));
      await waitFor(() => expect(moves()).toHaveLength(i + 2));
      await settle();
      expect(moves(), `only one move is under way after reply ${i + 1}`).toHaveLength(i + 2);
      expect(moves()[i + 1]).toEqual(expectedBodies[i]);
      expect(shownNames(), `an earlier answer does not undo the later moves on screen (reply ${i + 1})`).toEqual(['Bread', 'Milk', 'Butter', 'Eggs']);
    }
    pending[3].held.resolve(moveOnServer(pending[3].request));
    await settle();
    expect(shownNames()).toEqual(['Bread', 'Milk', 'Butter', 'Eggs']);
    expect(serverItems.map((i) => i.name)).toEqual(['Bread', 'Milk', 'Butter', 'Eggs']);
    expect(document.activeElement).toBe(moveButton('Bread', 1, 4, 'down'));
    expect(getCount()).toBe(1);
  });

  it('an item added while a move is unanswered is shown at the end, after the moved order', async () => {
    const pending = holdMoves();
    fakeBackend.on('POST', ITEMS_URL, (request) => {
      const created = { id: JAM.id, name: (request.body as { name: string }).name };
      serverItems = [...serverItems, created];
      return { status: 201, data: created };
    });
    const { user } = await renderList();

    await user.click(moveButton('Bread', 3, 3, 'up'));
    await user.type(screen.getByPlaceholderText('New item name'), 'Jam');
    await user.click(screen.getByRole('button', { name: 'Add Item' }));
    await settle();
    expect(shownNames().slice(0, 3), 'the move is still shown while its answer is held').toEqual(['Milk', 'Bread', 'Eggs']);

    pending[0].held.resolve(moveOnServer(pending[0].request));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs', 'Jam']));
    await settle();
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs', 'Jam']);
    expect(moves()).toEqual([{ itemId: BREAD.id, body: { after: MILK.id } }]);
  });

});
