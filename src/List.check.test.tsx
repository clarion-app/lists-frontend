import React from 'react';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';

/**
 * Checking items off on the List screen. Each item has a native checkbox named
 * with its place ("Eggs (2 of 3) done"); a checked item's name is struck
 * through and followed by "Done <time>" in the viewer's own time zone; the
 * progress line under the title counts the items as shown. A check is shown
 * at once and sent in the one change queue with moves, one request at a time
 * in the order made; the server's answer becomes the shown list. A failed
 * check says what was not saved, drops the changes not yet sent and shows the
 * list as saved.
 *
 * The real slice and the real component run through the manifest route; only
 * the transport under `createBaseQuery` is scripted. Replies can be held so
 * the screen is looked at before the server answers.
 *
 * Times are shown in a time zone other than UTC, so a time shown in UTC (or
 * the ISO text itself) is noticed: the zone is set before anything in this
 * file makes a `Date`, and Node applies a change of `process.env.TZ` at once.
 */

const ORIGINAL_TZ = vi.hoisted(() => {
  const original = process.env.TZ;
  process.env.TZ = 'America/New_York';
  return original;
});

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, connectionFailure, holdReply, type FakeReply, type FakeRequest, type HeldReply } from './testing/fakeBackend';
import { createTestStore, renderAtRoute } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');
const List = exportsOfIndex['List'] as React.ComponentType;

const PATH = '/clarion-app/lists/:id';
const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';
const LIST_URL = `/lists/${LIST_ID}`;
const ITEMS_URL = `/lists/${LIST_ID}/items`;
const CHECK_PATH = new RegExp(`^/lists/${LIST_ID}/items/([^/]+)/(check|uncheck)$`);
const MOVE_PATH = new RegExp(`^/lists/${LIST_ID}/items/([^/]+)/move$`);

type Item = { id: string; name: string; done_at: string | null };
type Place = { to: 'first' | 'last' } | { before: string } | { after: string };

// Ids in neither name order nor screen order.
const MILK: Item = { id: 'c0000000-0000-4000-8000-000000000003', name: 'Milk', done_at: null };
const EGGS: Item = { id: 'a0000000-0000-4000-8000-000000000001', name: 'Eggs', done_at: null };
const BREAD: Item = { id: 'd0000000-0000-4000-8000-000000000004', name: 'Bread', done_at: null };
const JAM: Item = { id: 'e0000000-0000-4000-8000-000000000005', name: 'Jam', done_at: null };

const NOT_CHECKED = 'The item was not checked off.';
const NOT_UNCHECKED = 'The item was not unchecked.';
const NOT_SAVED_503 = 'The change could not be saved. Nothing was changed.';

/** A time saved earlier, before the screen was opened. */
const EARLIER = '2026-12-11T13:05:00Z';

const KNOWN_NAMES = ['Milk', 'Eggs', 'Bread', 'Jam', 'Brown eggs', 'Brown bread'];

/** The list the fake server holds; every answer is built from it at the time of the answer. */
let serverItems: Item[];
/** The fake server's clock: each check it saves takes the next minute. */
let serverClock: number;

function nextServerTime(): string {
  const iso = new Date(serverClock).toISOString().replace('.000Z', 'Z');
  serverClock += 60_000;
  return iso;
}

function listOf(items: Item[]) {
  return {
    id: LIST_ID,
    name: 'Groceries',
    items: items.map((i) => ({ id: i.id, name: i.name, done: i.done_at !== null, done_at: i.done_at })),
    progress: { done: items.filter((i) => i.done_at !== null).length, total: items.length },
  };
}

function serveList(): void {
  fakeBackend.on('GET', LIST_URL, () => ({ status: 200, data: listOf(serverItems) }));
}

/** The server's check and uncheck: set or clear the item's time, refuse an item it does not hold. */
function checkOnServer(request: FakeRequest): FakeReply {
  const [, itemId, kind] = CHECK_PATH.exec(request.path)!;
  const item = serverItems.find((i) => i.id === itemId);
  if (!item) return { status: 404, data: { message: 'No item with this id in this list.' } };
  if (kind === 'check' && item.done_at === null) item.done_at = nextServerTime();
  if (kind === 'uncheck') item.done_at = null;
  return { status: 200, data: listOf(serverItems) };
}

function serveChecks(): void {
  fakeBackend.onPattern('POST', CHECK_PATH, checkOnServer);
}

type Pending = Array<{ request: FakeRequest; held: HeldReply }>;

/** Checks and unchecks held until the test answers them, in the order they arrive. */
function holdChecks(): Pending {
  const pending: Pending = [];
  fakeBackend.onPattern('POST', CHECK_PATH, (request) => {
    const held = holdReply();
    pending.push({ request, held });
    return held.promise;
  });
  return pending;
}

function applyMove(items: Item[], itemId: string, place: Place): Item[] {
  const moved = items.find((i) => i.id === itemId)!;
  const others = items.filter((i) => i.id !== itemId);
  let k: number;
  if ('to' in place) k = place.to === 'first' ? 0 : others.length;
  else if ('before' in place) k = others.findIndex((i) => i.id === place.before);
  else k = others.findIndex((i) => i.id === place.after) + 1;
  return [...others.slice(0, k), moved, ...others.slice(k)];
}

function moveOnServer(request: FakeRequest): FakeReply {
  serverItems = applyMove(serverItems, MOVE_PATH.exec(request.path)![1], request.body as Place);
  return { status: 200, data: listOf(serverItems) };
}

/** Every change answered with the whole list (checks, unchecks and moves), in the order sent. */
function changes(): Array<{ kind: string; itemId: string; body: unknown }> {
  return fakeBackend.requests
    .filter((r) => r.method === 'POST' && (CHECK_PATH.test(r.path) || MOVE_PATH.test(r.path)))
    .map((r) => {
      const check = CHECK_PATH.exec(r.path);
      if (check) return { kind: check[2], itemId: check[1], body: r.body };
      return { kind: 'move', itemId: MOVE_PATH.exec(r.path)![1], body: r.body };
    });
}

async function renderList(waitForName: string | null = 'Milk') {
  const user = userEvent.setup();
  const view = renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);
  if (waitForName === null) await screen.findByTestId('list-progress');
  else await screen.findAllByText(waitForName);
  return { user, ...view };
}

function box(name: string, place: number, count: number): HTMLInputElement {
  return screen.getByRole('checkbox', { name: `${name} (${place} of ${count}) done` }) as HTMLInputElement;
}

/** The element showing exactly `name` (the item's name, not its editor). */
function nameElement(name: string): HTMLElement {
  return screen.getByText((_, element) => element !== null && element.children.length === 0 && element.textContent === name);
}

/** The smallest element holding both the item's checkbox and its name: the item's row. */
function rowOf(checkbox: HTMLElement, name: string): HTMLElement {
  const shown = nameElement(name);
  let row = checkbox.parentElement;
  while (row !== null && !row.contains(shown)) row = row.parentElement;
  expect(row, `the row of ${name}`).not.toBeNull();
  return row as HTMLElement;
}

/** Whether the name is shown struck through: on itself or on a wrapper inside its row, not around the checkbox. */
function isStruck(name: string): boolean {
  let element: HTMLElement | null = nameElement(name);
  while (element !== null && element.querySelector('input[type="checkbox"]') === null) {
    const decoration = `${element.style.textDecoration} ${getComputedStyle(element).textDecoration ?? ''}`;
    if (decoration.includes('line-through')) return true;
    element = element.parentElement;
  }
  return false;
}

/** The time a viewer in this file's zone is shown for a saved completion time. */
function shownTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The done display of an item: its `<time>` (text and dateTime), or null when there is none. */
function doneTime(name: string, place: number, count: number): { text: string; dateTime: string; rowText: string } | null {
  const row = rowOf(box(name, place, count), name);
  const time = row.querySelector('time');
  if (time === null) {
    expect(row.textContent ?? '', `${name} shows no Done text`).not.toMatch(/Done /);
    return null;
  }
  return { text: time.textContent ?? '', dateTime: time.getAttribute('datetime') ?? '', rowText: row.textContent ?? '' };
}

function expectDoneAt(name: string, place: number, count: number, iso: string): void {
  expect(box(name, place, count).checked, `${name} is checked`).toBe(true);
  expect(isStruck(name), `${name} is struck through`).toBe(true);
  const shown = doneTime(name, place, count);
  expect(shown, `${name} shows when it was done`).not.toBeNull();
  expect(shown!.dateTime).toBe(iso);
  expect(shown!.text).toBe(shownTime(iso));
  expect(shown!.rowText).toContain(`Done ${shownTime(iso)}`);
}

function expectNotDone(name: string, place: number, count: number): void {
  expect(box(name, place, count).checked, `${name} is not checked`).toBe(false);
  expect(isStruck(name), `${name} is not struck through`).toBe(false);
  expect(doneTime(name, place, count), `${name} shows no time`).toBeNull();
}

function progressText(): string {
  return screen.getByTestId('list-progress').textContent ?? '';
}

function shownNames(): string[] {
  const names = new Set([...KNOWN_NAMES, ...serverItems.map((i) => i.name)]);
  return screen
    .queryAllByText((_, element) => element !== null && element.children.length === 0 && names.has(element.textContent ?? ''))
    .map((e) => e.textContent ?? '');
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

async function tabTo(user: ReturnType<typeof userEvent.setup>, target: HTMLElement): Promise<void> {
  for (let i = 0; i < 60 && document.activeElement !== target; i++) {
    await user.tab();
  }
  expect(document.activeElement, 'the control is reached with Tab').toBe(target);
}

describe('List screen: checking items off', () => {
  beforeEach(() => {
    fakeBackend.reset();
    serverItems = [MILK, EGGS, BREAD].map((i) => ({ ...i }));
    serverClock = Date.parse('2026-12-12T15:30:00Z');
    serveList();
  });

  afterAll(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it('runs in a zone other than UTC', () => {
    expect(new Date('2026-12-12T15:30:00Z').getHours()).toBe(10);
    expect(shownTime('2026-12-12T15:30:00Z')).toContain('10:30');
  });

  // -----------------------------------------------------------------
  // the control, its name and the done display
  // -----------------------------------------------------------------

  it('gives every item a checkbox named with its place, checked when the item is done', async () => {
    serverItems[2].done_at = EARLIER;
    await renderList();

    for (const [name, place] of [['Milk', 1], ['Eggs', 2], ['Bread', 3]] as const) {
      expect(box(name, place, 3)).toHaveAttribute('type', 'checkbox');
    }
    expectNotDone('Milk', 1, 3);
    expectNotDone('Eggs', 2, 3);
    expectDoneAt('Bread', 3, 3, EARLIER);
    expect(progressText()).toBe('1 of 3 done');
    expect(screen.getByTestId('list-progress')).toHaveAttribute('aria-live', 'polite');
  });

  it('gives two items with the same name different checkbox names', async () => {
    const otherMilk: Item = { id: 'f0000000-0000-4000-8000-000000000006', name: 'Milk', done_at: null };
    serverItems = [{ ...MILK }, { ...EGGS }, otherMilk];
    serveChecks();
    const { user } = await renderList();

    expect(box('Milk', 1, 3)).not.toBe(box('Milk', 3, 3));

    await user.click(box('Milk', 3, 3));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ kind: 'check', itemId: otherMilk.id, body: undefined });
    await settle();
    expect(box('Milk', 3, 3).checked).toBe(true);
    expect(box('Milk', 1, 3).checked).toBe(false);
  });

  // -----------------------------------------------------------------
  // check, uncheck, check again
  // -----------------------------------------------------------------

  it('a click sends one check with no body, shows it at once, and then shows the time the server saved', async () => {
    const pending = holdChecks();
    const { user } = await renderList();
    expect(progressText()).toBe('0 of 3 done');

    await user.click(box('Eggs', 2, 3));

    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].held.resolved).toBe(false);
    expect(fakeBackend.writes().map((r) => ({ method: r.method, path: r.path, body: r.body }))).toEqual([
      { method: 'POST', path: `${ITEMS_URL}/${EGGS.id}/check`, body: undefined },
    ]);
    expect(box('Eggs', 2, 3).checked, 'checked before the server answers').toBe(true);
    expect(isStruck('Eggs'), 'struck through before the server answers').toBe(true);
    expect(progressText()).toBe('1 of 3 done');

    pending[0].held.resolve(checkOnServer(pending[0].request));
    await settle();

    expectDoneAt('Eggs', 2, 3, '2026-12-12T15:30:00Z');
    expect(doneTime('Eggs', 2, 3)!.text).toContain('10:30');
    expectNotDone('Milk', 1, 3);
    expectNotDone('Bread', 3, 3);
    expect(progressText()).toBe('1 of 3 done');
    expect(changes()).toHaveLength(1);
    expect(getCount(), 'the answer is shown without reading the list again').toBe(1);
  });

  it('an uncheck sends /uncheck and removes the strike-through and the time; a later check shows the new time', async () => {
    serverItems[1].done_at = EARLIER;
    serveChecks();
    const { user } = await renderList();
    expectDoneAt('Eggs', 2, 3, EARLIER);

    await user.click(box('Eggs', 2, 3));
    await waitFor(() => expect(changes()).toHaveLength(1));
    await settle();
    expect(changes()[0]).toEqual({ kind: 'uncheck', itemId: EGGS.id, body: undefined });
    expectNotDone('Eggs', 2, 3);
    expect(progressText()).toBe('0 of 3 done');

    serverClock = Date.parse('2026-12-12T18:45:00Z');
    await user.click(box('Eggs', 2, 3));
    await waitFor(() => expect(changes()).toHaveLength(2));
    await settle();
    expect(changes()[1]).toEqual({ kind: 'check', itemId: EGGS.id, body: undefined });
    expectDoneAt('Eggs', 2, 3, '2026-12-12T18:45:00Z');
    expect(progressText()).toBe('1 of 3 done');
  });

  it('Space on the focused checkbox checks and unchecks the item and focus stays on the same control', async () => {
    serveChecks();
    const { user } = await renderList();
    const control = box('Eggs', 2, 3);

    await tabTo(user, control);
    await user.keyboard(' ');
    await waitFor(() => expect(changes()).toHaveLength(1));
    await settle();

    expect(box('Eggs', 2, 3), 'the same element, not a new one').toBe(control);
    expect(control.checked).toBe(true);
    expect(document.activeElement).toBe(control);

    await user.keyboard(' ');
    await waitFor(() => expect(changes()).toHaveLength(2));
    await settle();

    expect(changes().map((c) => c.kind)).toEqual(['check', 'uncheck']);
    expect(box('Eggs', 2, 3)).toBe(control);
    expect(control.checked).toBe(false);
    expect(document.activeElement).toBe(control);
  });

  // -----------------------------------------------------------------
  // one queue, one request at a time, in the order made
  // -----------------------------------------------------------------

  it('sends ten quick checks of different items one at a time in the order made, then shows the last answer', async () => {
    serverItems = Array.from({ length: 10 }, (_, i) => ({
      id: `0000000${i}-0000-4000-8000-000000000000`,
      name: `Item ${i + 1}`,
      done_at: null,
    }));
    const pending = holdChecks();
    const { user } = await renderList('Item 1');
    // Clicked in an order other than the shown one.
    const clickOrder = [3, 1, 10, 2, 7, 5, 9, 4, 8, 6];

    for (const place of clickOrder) {
      await user.click(box(`Item ${place}`, place, 10));
    }
    await settle();

    expect(changes(), 'only the first is sent until it is answered').toHaveLength(1);
    for (let place = 1; place <= 10; place++) {
      expect(box(`Item ${place}`, place, 10).checked, `Item ${place} shown checked at once`).toBe(true);
    }
    expect(progressText()).toBe('10 of 10 done');

    for (let i = 0; i < 10; i++) {
      pending[i].held.resolve(checkOnServer(pending[i].request));
      if (i < 9) {
        await waitFor(() => expect(changes()).toHaveLength(i + 2));
      }
      await settle();
      expect(changes(), `one request under way after reply ${i + 1}`).toHaveLength(Math.min(i + 2, 10));
      expect(progressText(), `an earlier answer does not undo the later checks on screen (reply ${i + 1})`).toBe('10 of 10 done');
    }

    expect(changes().map((c) => c.itemId)).toEqual(clickOrder.map((place) => serverItems.find((s) => s.name === `Item ${place}`)!.id));
    expect(changes().every((c) => c.kind === 'check' && c.body === undefined)).toBe(true);
    // Each saved with the server's time, the first click's item first.
    for (const [k, place] of clickOrder.entries()) {
      expectDoneAt(`Item ${place}`, place, 10, new Date(Date.parse('2026-12-12T15:30:00Z') + k * 60_000).toISOString().replace('.000Z', 'Z'));
    }
    expect(getCount()).toBe(1);
  });

  it('sends check, uncheck, check of one item one at a time in that order and shows the last answer\'s time', async () => {
    const pending = holdChecks();
    const { user } = await renderList();

    await user.click(box('Milk', 1, 3));
    expect(box('Milk', 1, 3).checked).toBe(true);
    await user.click(box('Milk', 1, 3));
    expect(box('Milk', 1, 3).checked).toBe(false);
    await user.click(box('Milk', 1, 3));
    expect(box('Milk', 1, 3).checked).toBe(true);
    await settle();
    expect(changes().map((c) => c.kind)).toEqual(['check']);

    pending[0].held.resolve(checkOnServer(pending[0].request));
    await waitFor(() => expect(changes()).toHaveLength(2));
    await settle();
    expect(changes().map((c) => c.kind)).toEqual(['check', 'uncheck']);
    expect(box('Milk', 1, 3).checked, 'an earlier answer does not undo the later change on screen').toBe(true);

    pending[1].held.resolve(checkOnServer(pending[1].request));
    await waitFor(() => expect(changes()).toHaveLength(3));
    await settle();
    expect(changes().map((c) => c.kind)).toEqual(['check', 'uncheck', 'check']);
    expect(box('Milk', 1, 3).checked).toBe(true);

    serverClock = Date.parse('2026-12-12T20:00:00Z');
    pending[2].held.resolve(checkOnServer(pending[2].request));
    await settle();

    expect(changes()).toHaveLength(3);
    expect(changes().every((c) => c.itemId === MILK.id)).toBe(true);
    expectDoneAt('Milk', 1, 3, '2026-12-12T20:00:00Z');
    expect(progressText()).toBe('1 of 3 done');
  });

  it('sends a move and a check made together in the order made, one at a time', async () => {
    const pendingChecks = holdChecks();
    const pendingMoves: Pending = [];
    fakeBackend.onPattern('POST', MOVE_PATH, (request) => {
      const held = holdReply();
      pendingMoves.push({ request, held });
      return held.promise;
    });
    const { user } = await renderList();

    await user.click(screen.getByRole('button', { name: 'Move Bread (3 of 3) up' }));
    await user.click(box('Milk', 1, 3));
    await settle();

    expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']);
    expect(box('Milk', 1, 3).checked).toBe(true);
    expect(changes()).toEqual([{ kind: 'move', itemId: BREAD.id, body: { after: MILK.id } }]);

    pendingMoves[0].held.resolve(moveOnServer(pendingMoves[0].request));
    await waitFor(() => expect(changes()).toHaveLength(2));
    await settle();
    expect(changes()[1]).toEqual({ kind: 'check', itemId: MILK.id, body: undefined });
    expect(box('Milk', 1, 3).checked, 'the move\'s answer does not undo the check on screen').toBe(true);

    pendingChecks[0].held.resolve(checkOnServer(pendingChecks[0].request));
    await settle();
    expect(changes()).toHaveLength(2);
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Eggs']);
    expectDoneAt('Milk', 1, 3, '2026-12-12T15:30:00Z');
  });

  it('does not let a list read started before a check bring back the unchecked state, and reads once more', async () => {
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
      return { status: 200, data: { id: BREAD.id, name } };
    });
    serveChecks();

    // A rename makes the screen read the list again; that answer is held.
    await user.click(screen.getAllByRole('button', { name: 'Edit' })[2]);
    const renameInput = screen.getByDisplayValue('Bread');
    await user.clear(renameInput);
    await user.type(renameInput, 'Brown bread');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(heldGets).toHaveLength(1));
    expect(heldGets[0].answer.every((i) => i.done_at === null)).toBe(true);

    // A check is made and answered while that read is still unanswered.
    await user.click(box('Eggs', 2, 3));
    await waitFor(() => expect(changes()).toHaveLength(1));
    await settle();
    expect(serverItems.find((i) => i.id === EGGS.id)!.done_at).toBe('2026-12-12T15:30:00Z');

    // The older read now answers with the state from before the check.
    heldGets[0].held.resolve({ status: 200, data: listOf(heldGets[0].answer) });
    await settle();
    expect(box('Eggs', 2, 3).checked, 'the older state does not come back').toBe(true);
    expect(progressText()).toBe('1 of 3 done');

    // Exactly one further read follows, and its answer is shown.
    await waitFor(() => expect(heldGets).toHaveLength(2));
    expect(box('Eggs', 2, 3).checked).toBe(true);
    heldGets[1].held.resolve({ status: 200, data: listOf(serverItems) });
    await settle();
    expectDoneAt('Eggs', 2, 3, '2026-12-12T15:30:00Z');
    expect(shownNames()).toEqual(['Milk', 'Eggs', 'Brown bread']);
    expect(heldGets).toHaveLength(2);
    expect(getCount()).toBe(3);
  });

  it('keeps an item the server answers as done without a readable time checked while an older read is answered', async () => {
    // A stored completion time the server cannot read is answered as done, with no time.
    const withUnreadableMilk = (items: Item[]) => {
      const list = listOf(items);
      list.items = list.items.map((i) => (i.id === MILK.id ? { ...i, done: true, done_at: null } : i));
      list.progress = { done: list.items.filter((i) => i.done).length, total: list.items.length };
      return list;
    };
    fakeBackend.on('GET', LIST_URL, () => ({ status: 200, data: withUnreadableMilk(serverItems) }));
    const { user } = await renderList();
    expect(box('Milk', 1, 3).checked, 'Milk is shown checked').toBe(true);
    expect(isStruck('Milk'), 'Milk is struck through').toBe(true);
    expect(doneTime('Milk', 1, 3), 'Milk shows no time').toBeNull();
    expect(progressText()).toBe('1 of 3 done');

    const heldGets: Array<{ held: HeldReply; answer: Item[] }> = [];
    fakeBackend.on('GET', LIST_URL, () => {
      const held = holdReply();
      heldGets.push({ held, answer: serverItems.map((i) => ({ ...i })) });
      return held.promise;
    });
    fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, (request) => {
      const name = (request.body as { name: string }).name;
      serverItems = serverItems.map((i) => (i.id === BREAD.id ? { ...i, name } : i));
      return { status: 200, data: { id: BREAD.id, name } };
    });
    fakeBackend.onPattern('POST', CHECK_PATH, (request) => {
      const reply = checkOnServer(request);
      return reply.status === 200 ? { status: 200, data: withUnreadableMilk(serverItems) } : reply;
    });

    // A rename makes the screen read the list again; that answer is held.
    await user.click(screen.getAllByRole('button', { name: 'Edit' })[2]);
    const renameInput = screen.getByDisplayValue('Bread');
    await user.clear(renameInput);
    await user.type(renameInput, 'Brown bread');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(heldGets).toHaveLength(1));

    // A check of Eggs is answered while that read is still unanswered: the
    // answer still says Milk is done.
    await user.click(box('Eggs', 2, 3));
    await waitFor(() => expect(changes()).toHaveLength(1));
    await settle();
    expect(box('Milk', 1, 3).checked, 'Milk is still shown checked after the answer').toBe(true);
    expect(isStruck('Milk'), 'Milk is still struck through after the answer').toBe(true);
    expect(box('Eggs', 2, 3).checked).toBe(true);
    expect(progressText()).toBe('2 of 3 done');

    // The older read answers, then the fresh one; Milk stays checked throughout.
    heldGets[0].held.resolve({ status: 200, data: withUnreadableMilk(heldGets[0].answer) });
    await settle();
    expect(box('Milk', 1, 3).checked, 'Milk is still shown checked after the older read').toBe(true);
    expect(progressText()).toBe('2 of 3 done');
    await waitFor(() => expect(heldGets).toHaveLength(2));
    heldGets[1].held.resolve({ status: 200, data: withUnreadableMilk(serverItems) });
    await settle();
    expect(box('Milk', 1, 3).checked).toBe(true);
    expect(doneTime('Milk', 1, 3), 'Milk still shows no time').toBeNull();
    expectDoneAt('Eggs', 2, 3, '2026-12-12T15:30:00Z');
    expect(progressText()).toBe('2 of 3 done');
  });

  // -----------------------------------------------------------------
  // failure: said, undone, the changes not yet sent dropped
  // -----------------------------------------------------------------

  it('a check that gets no answer says so, never sends the changes queued behind it, and shows the list as saved', async () => {
    const pending = holdChecks();
    const { user } = await renderList();
    const getsBefore = getCount();

    await user.click(box('Milk', 1, 3));
    await user.click(box('Eggs', 2, 3));
    await user.click(box('Bread', 3, 3));
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(progressText()).toBe('3 of 3 done');

    // Checked elsewhere meanwhile, so the read after the failure shows it.
    serverItems[2].done_at = EARLIER;
    pending[0].held.resolve(connectionFailure());

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_CHECKED} The connection failed.`]));
    await waitFor(() => expect(getCount()).toBe(getsBefore + 1));
    await waitFor(() => expect(box('Bread', 3, 3).checked).toBe(true));
    await settle();
    expect(changes(), 'the two checks not yet sent are never sent').toHaveLength(1);
    expectNotDone('Milk', 1, 3);
    expectNotDone('Eggs', 2, 3);
    expectDoneAt('Bread', 3, 3, EARLIER);
    expect(progressText()).toBe('1 of 3 done');
  });

  it('a check of an item removed elsewhere says so and the item is gone', async () => {
    fakeBackend.onPattern('POST', CHECK_PATH, () => {
      serverItems = serverItems.filter((i) => i.id !== BREAD.id);
      return { status: 404, data: { message: 'No item with this id in this list.' } };
    });
    const { user } = await renderList();

    await user.click(box('Bread', 3, 3));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_CHECKED} No item with this id in this list.`]));
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Eggs']));
    expect(screen.queryByRole('checkbox', { name: /^Bread / })).not.toBeInTheDocument();
    expect(progressText()).toBe('0 of 2 done');
  });

  it('a check the server could not save says so, shows the item unchecked, and the next change clears the alert', async () => {
    fakeBackend.onPattern('POST', CHECK_PATH, { status: 503, data: { message: NOT_SAVED_503 } });
    const { user } = await renderList();

    await user.click(box('Eggs', 2, 3));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_CHECKED} ${NOT_SAVED_503}`]));
    await settle();
    expectNotDone('Eggs', 2, 3);
    expect(progressText()).toBe('0 of 3 done');

    // A reply scripted for the exact path wins over the failing pattern.
    fakeBackend.on('POST', `${ITEMS_URL}/${MILK.id}/check`, checkOnServer);
    await user.click(box('Milk', 1, 3));
    await waitFor(() => expect(alertTexts()).toEqual([]));
    await settle();
    expectDoneAt('Milk', 1, 3, '2026-12-12T15:30:00Z');
  });

  it('an uncheck the server could not save says the item was not unchecked and shows it checked with its time', async () => {
    serverItems[1].done_at = EARLIER;
    fakeBackend.onPattern('POST', CHECK_PATH, { status: 503, data: { message: NOT_SAVED_503 } });
    const { user } = await renderList();

    await user.click(box('Eggs', 2, 3));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_UNCHECKED} ${NOT_SAVED_503}`]));
    await settle();
    expect(changes()).toEqual([{ kind: 'uncheck', itemId: EGGS.id, body: undefined }]);
    expectDoneAt('Eggs', 2, 3, EARLIER);
    expect(progressText()).toBe('1 of 3 done');
  });

  // -----------------------------------------------------------------
  // size, renames, adds, removals, an empty list
  // -----------------------------------------------------------------

  it('in a 500-item list, checking the last item shows it at once with one request', { timeout: 30000 }, async () => {
    serverItems = Array.from({ length: 500 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: `Item ${i + 1}`,
      done_at: null,
    }));
    const pending = holdChecks();
    const { user } = await renderList('Item 500');

    await user.click(box('Item 500', 500, 500));

    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].held.resolved).toBe(false);
    expect(box('Item 500', 500, 500).checked).toBe(true);
    expect(progressText()).toBe('1 of 500 done');
    expect(changes()).toEqual([{ kind: 'check', itemId: serverItems[499].id, body: undefined }]);

    pending[0].held.resolve(checkOnServer(pending[0].request));
    await settle();
    expect(changes()).toHaveLength(1);
    expect(box('Item 500', 500, 500).checked).toBe(true);
  });

  it('the row being renamed keeps its checkbox, and a rename saved after a check leaves the item checked', async () => {
    serveChecks();
    fakeBackend.on('PATCH', `${ITEMS_URL}/${EGGS.id}`, (request) => {
      const name = (request.body as { name: string }).name;
      serverItems = serverItems.map((i) => (i.id === EGGS.id ? { ...i, name } : i));
      const saved = serverItems.find((i) => i.id === EGGS.id)!;
      return { status: 200, data: { id: saved.id, name: saved.name, done: saved.done_at !== null, done_at: saved.done_at } };
    });
    const { user } = await renderList();
    const control = box('Eggs', 2, 3);

    await user.click(control);
    await waitFor(() => expect(changes()).toHaveLength(1));
    await settle();
    expect(control.checked).toBe(true);

    await user.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    const editor = screen.getByDisplayValue('Eggs');
    expect(box('Eggs', 2, 3), 'the row being renamed keeps the same checkbox').toBe(control);
    expect(control.checked).toBe(true);

    await user.clear(editor);
    await user.type(editor, 'Brown eggs');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Brown eggs');
    await settle();

    expect(fakeBackend.calls('PATCH', `${ITEMS_URL}/${EGGS.id}`).map((r) => r.body)).toEqual([{ name: 'Brown eggs' }]);
    expect(box('Brown eggs', 2, 3), 'the same checkbox after the rename is saved').toBe(control);
    expectDoneAt('Brown eggs', 2, 3, '2026-12-12T15:30:00Z');
    expect(progressText()).toBe('1 of 3 done');
  });

  it('counts an added item and a removed checked item once the list is read again', async () => {
    serverItems[1].done_at = EARLIER;
    fakeBackend.on('POST', ITEMS_URL, (request) => {
      const created: Item = { id: JAM.id, name: (request.body as { name: string }).name, done_at: null };
      serverItems = [...serverItems, created];
      return { status: 201, data: { id: created.id, name: created.name, done: false, done_at: null } };
    });
    fakeBackend.on('DELETE', `${ITEMS_URL}/${EGGS.id}`, () => {
      serverItems = serverItems.filter((i) => i.id !== EGGS.id);
      return { status: 204 };
    });
    const { user } = await renderList();
    expect(progressText()).toBe('1 of 3 done');

    await user.type(screen.getByPlaceholderText('New item name'), 'Jam');
    await user.click(screen.getByRole('button', { name: 'Add Item' }));
    await screen.findByText('Jam');
    await waitFor(() => expect(progressText()).toBe('1 of 4 done'));
    expectNotDone('Jam', 4, 4);

    await user.click(screen.getAllByRole('button', { name: 'Delete' })[1]);
    await waitFor(() => expect(shownNames()).toEqual(['Milk', 'Bread', 'Jam']));
    expect(progressText()).toBe('0 of 3 done');
  });

  it('while a check is unanswered, shows Done with this browser\'s own time, then the server\'s', async () => {
    const pending = holdChecks();
    const { user } = await renderList();

    const before = Date.now();
    await user.click(box('Eggs', 2, 3));
    await waitFor(() => expect(pending).toHaveLength(1));
    const after = Date.now();

    expect(pending[0].held.resolved).toBe(false);
    const shown = doneTime('Eggs', 2, 3);
    expect(shown, 'Eggs shows when it was done before the server answers').not.toBeNull();
    const browserTime = Date.parse(shown!.dateTime);
    expect(browserTime, 'the time is this browser\'s time of the click').toBeGreaterThanOrEqual(before);
    expect(browserTime, 'the time is this browser\'s time of the click').toBeLessThanOrEqual(after);
    expect(shown!.text).toBe(shownTime(shown!.dateTime));
    expect(shown!.rowText).toContain(`Done ${shownTime(shown!.dateTime)}`);

    pending[0].held.resolve(checkOnServer(pending[0].request));
    await waitFor(() => expect(doneTime('Eggs', 2, 3)?.dateTime).toBe('2026-12-12T15:30:00Z'));
    expectDoneAt('Eggs', 2, 3, '2026-12-12T15:30:00Z');
  });

  it('reads the list again each time the screen is opened, so a check made elsewhere shows even when the list is cached', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[`/clarion-app/lists/${LIST_ID}`]}>
        <Provider store={createTestStore()}>
          <Link to="/elsewhere">Go elsewhere</Link>
          <Link to={`/clarion-app/lists/${LIST_ID}`}>Open the list</Link>
          <Routes>
            <Route path={PATH} element={<List />} />
            <Route path="/elsewhere" element={<div data-testid="elsewhere" />} />
          </Routes>
        </Provider>
      </MemoryRouter>,
    );
    await screen.findAllByText('Milk');
    expect(getCount()).toBe(1);
    expectNotDone('Eggs', 2, 3);

    await user.click(screen.getByText('Go elsewhere'));
    await screen.findByTestId('elsewhere');

    // Checked on another node; this node has received it.
    serverItems[1].done_at = EARLIER;

    await user.click(screen.getByText('Open the list'));
    await screen.findAllByText('Milk');

    await waitFor(() => expect(getCount(), 'the list is read again on opening, although it is cached').toBe(2));
    await waitFor(() => expect(box('Eggs', 2, 3).checked).toBe(true));
    expectDoneAt('Eggs', 2, 3, EARLIER);
    expect(progressText()).toBe('1 of 3 done');
  });

  it('shows No items on an empty list', async () => {
    serverItems = [];
    await renderList(null);

    expect(progressText()).toBe('No items');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });
});
