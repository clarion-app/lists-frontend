import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';

/**
 * Uncheck all on the List screen. The button sits by the progress line and is
 * disabled while no shown item is checked. Activating it asks first, inline
 * (`role="alertdialog"`): `Uncheck all items in "<list>"? This clears <N>
 * check marks.` Cancel or Escape closes the question with nothing changed and
 * focus back on the button; confirming shows every item unchecked at once,
 * sends one request in the change queue, and moves focus to the progress line.
 * A failure says the check marks were not cleared and shows the list as saved.
 *
 * The real slice and the real component run through the manifest routes; only
 * the transport under `createBaseQuery` is scripted. Replies can be held so
 * the screen is looked at before the server answers.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, connectionFailure, holdReply, type FakeReply, type FakeRequest, type HeldReply } from './testing/fakeBackend';
import { renderAtRoute, createTestStore } from './testing/renderWithStore';
import { listsApi } from './listsApi';

const exportsOfIndex: Record<string, unknown> = await import('./index');
const List = exportsOfIndex['List'] as React.ComponentType;
const Lists = exportsOfIndex['Lists'] as React.ComponentType;

const PATH = '/clarion-app/lists/:id';
const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';
const LIST_URL = `/lists/${LIST_ID}`;
const UNCHECK_ALL_URL = `/lists/${LIST_ID}/uncheck-all`;
const CHECK_PATH = new RegExp(`^/lists/${LIST_ID}/items/([^/]+)/(check|uncheck)$`);

const OTHER_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const OTHER_URL = `/lists/${OTHER_ID}`;

type Item = { id: string; name: string; done_at: string | null };

const EARLIER = '2026-12-11T13:05:00Z';
const LATER = '2026-12-12T15:30:00Z';

// Ids in neither name order nor screen order.
const MILK: Item = { id: 'c0000000-0000-4000-8000-000000000003', name: 'Milk', done_at: EARLIER };
const EGGS: Item = { id: 'a0000000-0000-4000-8000-000000000001', name: 'Eggs', done_at: null };
const BREAD: Item = { id: 'd0000000-0000-4000-8000-000000000004', name: 'Bread', done_at: EARLIER };
const JAM: Item = { id: 'e0000000-0000-4000-8000-000000000005', name: 'Jam', done_at: EARLIER };
const RICE: Item = { id: 'b0000000-0000-4000-8000-000000000002', name: 'Rice', done_at: null };

const QUESTION_3 = 'Uncheck all items in "Groceries"? This clears 3 check marks.';
const NOT_CLEARED = 'The check marks were not cleared.';
const NOT_SAVED_503 = 'The change could not be saved. Nothing was changed.';

/** The list the fake server holds; every answer is built from it at the time of the answer. */
let serverItems: Item[];

function listOf(items: Item[], id = LIST_ID, name = 'Groceries') {
  return {
    id,
    name,
    items: items.map((i) => ({ id: i.id, name: i.name, done: i.done_at !== null, done_at: i.done_at })),
    progress: { done: items.filter((i) => i.done_at !== null).length, total: items.length },
  };
}

function serveList(): void {
  fakeBackend.on('GET', LIST_URL, () => ({ status: 200, data: listOf(serverItems) }));
}

/** The server's Uncheck all: every item's check mark cleared. */
function uncheckAllOnServer(): FakeReply {
  serverItems = serverItems.map((i) => ({ ...i, done_at: null }));
  return { status: 200, data: listOf(serverItems) };
}

function checkOnServer(request: FakeRequest): FakeReply {
  const [, itemId, kind] = CHECK_PATH.exec(request.path)!;
  serverItems = serverItems.map((i) => (i.id === itemId ? { ...i, done_at: kind === 'check' ? LATER : null } : i));
  return { status: 200, data: listOf(serverItems) };
}

type Pending = Array<{ request: FakeRequest; held: HeldReply }>;

function holdOn(method: string, path: string | RegExp): Pending {
  const pending: Pending = [];
  const handler = (request: FakeRequest) => {
    const held = holdReply();
    pending.push({ request, held });
    return held.promise;
  };
  if (typeof path === 'string') fakeBackend.on(method, path, handler);
  else fakeBackend.onPattern(method, path, handler);
  return pending;
}

async function renderList(waitForName: string | null = 'Milk') {
  const user = userEvent.setup();
  const view = renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);
  if (waitForName === null) await screen.findByTestId('list-progress');
  else await screen.findByText(waitForName);
  return { user, ...view };
}

/** The `Uncheck all` button by the progress line (not the one inside the question). */
function opener(): HTMLButtonElement {
  const outside = screen
    .getAllByRole('button', { name: 'Uncheck all' })
    .filter((button) => button.closest('[role="alertdialog"]') === null);
  expect(outside, 'one Uncheck all button outside the question').toHaveLength(1);
  return outside[0] as HTMLButtonElement;
}

function dialog(): HTMLElement {
  return screen.getByRole('alertdialog');
}

function noDialog(): void {
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
}

function box(name: string, place: number, count: number): HTMLInputElement {
  return screen.getByRole('checkbox', { name: `${name} (${place} of ${count}) done` }) as HTMLInputElement;
}

/** Each item's shown check state, in screen order. */
function shownChecks(): boolean[] {
  return screen.getAllByRole('checkbox').map((control) => (control as HTMLInputElement).checked);
}

function progressLine(): HTMLElement {
  return screen.getByTestId('list-progress');
}

function progressText(): string {
  return progressLine().textContent ?? '';
}

function alertTexts(): string[] {
  return screen.queryAllByRole('alert').map((a) => a.textContent ?? '');
}

function getCount(): number {
  return fakeBackend.calls('GET', LIST_URL).length;
}

function writes(): Array<{ method: string; path: string; body: unknown }> {
  return fakeBackend.writes().map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

/** Let the slice and the component finish what they started. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

/** Open the question and wait until focus is on its Cancel button. */
async function openQuestion(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(opener());
  const question = await screen.findByRole('alertdialog');
  const cancel = within(question).getByRole('button', { name: 'Cancel' });
  await waitFor(() => expect(document.activeElement, 'focus moves to Cancel').toBe(cancel));
  return question;
}

describe('List screen: Uncheck all', () => {
  beforeEach(() => {
    fakeBackend.reset();
    serverItems = [MILK, EGGS, BREAD, JAM, RICE].map((i) => ({ ...i }));
    serveList();
  });

  // -----------------------------------------------------------------
  // when it can be used
  // -----------------------------------------------------------------

  it('is disabled while no item is checked', async () => {
    serverItems = serverItems.map((i) => ({ ...i, done_at: null }));
    await renderList();

    expect(progressText()).toBe('0 of 5 done');
    expect(opener()).toBeDisabled();
  });

  it('is disabled on an empty list, which shows No items', async () => {
    serverItems = [];
    await renderList(null);

    expect(progressText()).toBe('No items');
    expect(opener()).toBeDisabled();
  });

  it('becomes usable once an item is checked on the screen', async () => {
    serverItems = serverItems.map((i) => ({ ...i, done_at: null }));
    fakeBackend.onPattern('POST', CHECK_PATH, checkOnServer);
    const { user } = await renderList();
    expect(opener()).toBeDisabled();

    await user.click(box('Eggs', 2, 5));

    await waitFor(() => expect(opener()).toBeEnabled());
  });

  // -----------------------------------------------------------------
  // the question
  // -----------------------------------------------------------------

  it('asks first, naming the list and how many check marks it clears, with focus on Cancel', async () => {
    const { user } = await renderList();
    expect(progressText()).toBe('3 of 5 done');
    expect(opener()).toBeEnabled();
    noDialog();

    const question = await openQuestion(user);

    expect(screen.getByRole('alertdialog', { name: QUESTION_3 })).toBe(question);
    expect(question.textContent).toContain(QUESTION_3);
    expect(within(question).getByRole('button', { name: 'Uncheck all' })).toBeInTheDocument();
    expect(within(question).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(writes(), 'asking sends nothing').toEqual([]);
    expect(shownChecks()).toEqual([true, false, true, true, false]);
  });

  it('says "1 check mark" when one item is checked', async () => {
    serverItems = serverItems.map((i) => (i.id === JAM.id ? i : { ...i, done_at: null }));
    const { user } = await renderList();

    await openQuestion(user);

    expect(screen.getByRole('alertdialog', { name: 'Uncheck all items in "Groceries"? This clears 1 check mark.' })).toBe(
      dialog(),
    );
  });

  it('Cancel closes the question, sends nothing, changes nothing and returns focus to Uncheck all', async () => {
    const { user } = await renderList();
    const question = await openQuestion(user);

    await user.click(within(question).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => noDialog());
    await waitFor(() => expect(document.activeElement, 'focus back on the button').toBe(opener()));
    await settle();
    expect(writes()).toEqual([]);
    expect(shownChecks()).toEqual([true, false, true, true, false]);
    expect(progressText()).toBe('3 of 5 done');
    expect(opener()).toBeEnabled();
    expect(getCount()).toBe(1);
  });

  it('Escape closes the question, sends nothing, changes nothing and returns focus to Uncheck all', async () => {
    const { user } = await renderList();
    await openQuestion(user);

    await user.keyboard('{Escape}');

    await waitFor(() => noDialog());
    await waitFor(() => expect(document.activeElement, 'focus back on the button').toBe(opener()));
    await settle();
    expect(writes()).toEqual([]);
    expect(shownChecks()).toEqual([true, false, true, true, false]);
    expect(progressText()).toBe('3 of 5 done');
  });

  // -----------------------------------------------------------------
  // confirming
  // -----------------------------------------------------------------

  it('confirming clears every check at once, sends one request with no body, and moves focus to the progress line', async () => {
    const pending = holdOn('POST', UNCHECK_ALL_URL);
    const { user } = await renderList();
    const question = await openQuestion(user);

    await user.click(within(question).getByRole('button', { name: 'Uncheck all' }));

    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].held.resolved).toBe(false);
    noDialog();
    expect(shownChecks(), 'every item unchecked before the server answers').toEqual([false, false, false, false, false]);
    expect(progressText()).toBe('0 of 5 done');
    expect(opener(), 'nothing left to uncheck').toBeDisabled();
    await waitFor(() => expect(document.activeElement, 'focus on the progress line').toBe(progressLine()));
    expect(writes()).toEqual([{ method: 'POST', path: UNCHECK_ALL_URL, body: undefined }]);

    // The server cleared the three and, meanwhile, an item was added elsewhere: the answer is shown.
    uncheckAllOnServer();
    serverItems = [...serverItems, { id: 'f0000000-0000-4000-8000-000000000006', name: 'Tea', done_at: null }];
    pending[0].held.resolve({ status: 200, data: listOf(serverItems) });

    await waitFor(() => expect(progressText()).toBe('0 of 6 done'));
    await screen.findByText('Tea');
    await settle();
    expect(shownChecks()).toEqual([false, false, false, false, false, false]);
    expect(writes(), 'exactly one request').toHaveLength(1);
    expect(getCount(), 'the answer is shown without reading the list again').toBe(1);
    expect(alertTexts()).toEqual([]);
  });

  it('an Uncheck all made while a check is under way is sent after it, in the order made', async () => {
    const checks = holdOn('POST', CHECK_PATH);
    const unchecks = holdOn('POST', UNCHECK_ALL_URL);
    const { user } = await renderList();

    await user.click(box('Eggs', 2, 5));
    await waitFor(() => expect(checks).toHaveLength(1));
    const question = await openQuestion(user);
    expect(question, 'the check shown at once is counted').toHaveAccessibleName(
      'Uncheck all items in "Groceries"? This clears 4 check marks.',
    );
    await user.click(within(question).getByRole('button', { name: 'Uncheck all' }));

    await waitFor(() => expect(progressText()).toBe('0 of 5 done'));
    await settle();
    expect(unchecks, 'not sent before the check is answered').toHaveLength(0);
    expect(writes().map((w) => w.path)).toEqual([`/lists/${LIST_ID}/items/${EGGS.id}/check`]);

    checks[0].held.resolve(checkOnServer(checks[0].request));
    await waitFor(() => expect(unchecks).toHaveLength(1));
    expect(shownChecks(), 'the check\'s answer does not bring check marks back').toEqual([false, false, false, false, false]);
    expect(writes().map((w) => w.path)).toEqual([`/lists/${LIST_ID}/items/${EGGS.id}/check`, UNCHECK_ALL_URL]);

    unchecks[0].held.resolve(uncheckAllOnServer());
    await settle();
    await waitFor(() => expect(shownChecks()).toEqual([false, false, false, false, false]));
    expect(progressText()).toBe('0 of 5 done');
    expect(writes()).toHaveLength(2);
  });

  // -----------------------------------------------------------------
  // failure
  // -----------------------------------------------------------------

  it('an Uncheck all the server could not save says so and shows the check marks as saved', async () => {
    fakeBackend.on('POST', UNCHECK_ALL_URL, { status: 503, data: { message: NOT_SAVED_503 } });
    const { user } = await renderList();
    const getsBefore = getCount();
    const question = await openQuestion(user);

    await user.click(within(question).getByRole('button', { name: 'Uncheck all' }));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_CLEARED} ${NOT_SAVED_503}`]));
    await waitFor(() => expect(getCount(), 'the list is read again').toBe(getsBefore + 1));
    await waitFor(() => expect(shownChecks()).toEqual([true, false, true, true, false]));
    expect(progressText()).toBe('3 of 5 done');
    expect(fakeBackend.calls('POST', UNCHECK_ALL_URL)).toHaveLength(1);
  });

  it('an Uncheck all that gets no answer says the connection failed and shows the check marks as saved', async () => {
    fakeBackend.on('POST', UNCHECK_ALL_URL, connectionFailure());
    const { user } = await renderList();
    const getsBefore = getCount();
    const question = await openQuestion(user);

    await user.click(within(question).getByRole('button', { name: 'Uncheck all' }));

    await waitFor(() => expect(alertTexts()).toEqual([`${NOT_CLEARED} The connection failed.`]));
    await waitFor(() => expect(getCount(), 'the list is read again').toBe(getsBefore + 1));
    await waitFor(() => expect(shownChecks()).toEqual([true, false, true, true, false]));
    expect(progressText()).toBe('3 of 5 done');
    expect(opener()).toBeEnabled();
  });

  // -----------------------------------------------------------------
  // other lists and the Lists screen
  // -----------------------------------------------------------------

  it('a question left open when another list is opened on the same screen is closed, never asked of that list', async () => {
    const hardware: Item[] = [
      { id: '90000000-0000-4000-8000-000000000001', name: 'Nails', done_at: EARLIER },
      { id: '90000000-0000-4000-8000-000000000002', name: 'Screws', done_at: null },
      { id: '90000000-0000-4000-8000-000000000003', name: 'Glue', done_at: null },
    ];
    fakeBackend.on('GET', OTHER_URL, () => ({ status: 200, data: listOf(hardware, OTHER_ID, 'Hardware') }));
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[`/clarion-app/lists/${LIST_ID}`]}>
        <Provider store={createTestStore()}>
          <Link to={`/clarion-app/lists/${OTHER_ID}`}>Open Hardware</Link>
          <Routes>
            <Route path={PATH} element={<List />} />
          </Routes>
        </Provider>
      </MemoryRouter>,
    );
    await screen.findByText('Milk');
    await openQuestion(user);
    expect(dialog()).toHaveAccessibleName(QUESTION_3);

    // The same route with another id: the host keeps the same screen mounted.
    await user.click(screen.getByText('Open Hardware'));
    await screen.findByText('Nails');
    await waitFor(() => expect(progressText()).toBe('1 of 3 done'));

    expect(
      screen.queryByRole('alertdialog'),
      'no question carried over to Hardware (it would name Hardware with Groceries\' count)',
    ).not.toBeInTheDocument();
    expect(opener()).toBeEnabled();
    expect(writes(), 'nothing is sent').toEqual([]);

    // Asked again on Hardware, the question names Hardware and its own count.
    await openQuestion(user);
    expect(dialog()).toHaveAccessibleName('Uncheck all items in "Hardware"? This clears 1 check mark.');
  });

  it('leaves another list alone, and the Lists screen shows the cleared count at once on coming back', async () => {
    const hardware: Item[] = [
      { id: '90000000-0000-4000-8000-000000000001', name: 'Nails', done_at: EARLIER },
      { id: '90000000-0000-4000-8000-000000000002', name: 'Screws', done_at: null },
      { id: '90000000-0000-4000-8000-000000000003', name: 'Glue', done_at: EARLIER },
    ];
    fakeBackend.on('GET', OTHER_URL, () => ({ status: 200, data: listOf(hardware, OTHER_ID, 'Hardware') }));
    let heldLists: HeldReply | null = null;
    let holdTheListsRead = false;
    fakeBackend.on('GET', '/lists', () => {
      const now = { status: 200, data: [listOf(serverItems), listOf(hardware, OTHER_ID, 'Hardware')] };
      if (!holdTheListsRead) return now;
      heldLists = holdReply();
      return heldLists.promise;
    });
    fakeBackend.on('POST', UNCHECK_ALL_URL, uncheckAllOnServer);

    const store = createTestStore();
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/clarion-app/lists']}>
        <Provider store={store}>
          <Link to="/clarion-app/lists">Back to the lists</Link>
          <Routes>
            <Route path="/clarion-app/lists" element={<Lists />} />
            <Route path={PATH} element={<List />} />
          </Routes>
        </Provider>
      </MemoryRouter>,
    );
    const progressOf = (listId: string) => screen.getByTestId(`progress-${listId}`).textContent ?? '';
    await screen.findByText('Groceries');
    expect(progressOf(LIST_ID)).toBe('3 of 5 done');
    expect(progressOf(OTHER_ID)).toBe('2 of 3 done');

    // Hardware is opened first, so its list is in the cache too.
    await user.click(screen.getByText('Hardware'));
    await screen.findByText('Nails');
    const hardwareCached = listsApi.endpoints.getList.select(OTHER_ID)(store.getState() as never).data;
    expect(hardwareCached).toEqual(listOf(hardware, OTHER_ID, 'Hardware'));
    await user.click(screen.getByText('Back to the lists'));
    await screen.findByText('Groceries');
    await settle();

    // A read made now would answer from before the Uncheck all.
    const beforeTheUncheck = [listOf(serverItems), listOf(hardware, OTHER_ID, 'Hardware')];
    await user.click(screen.getByText('Groceries'));
    await screen.findByText('Milk');
    const question = await openQuestion(user);
    await user.click(within(question).getByRole('button', { name: 'Uncheck all' }));
    await waitFor(() => expect(fakeBackend.calls('POST', UNCHECK_ALL_URL)).toHaveLength(1));
    await waitFor(() => expect(progressText()).toBe('0 of 5 done'));
    await settle();

    expect(listsApi.endpoints.getList.select(OTHER_ID)(store.getState() as never).data, 'the other list is untouched').toEqual(
      hardwareCached,
    );

    holdTheListsRead = true;
    await user.click(screen.getByText('Back to the lists'));
    await screen.findByTestId(`progress-${LIST_ID}`);
    await waitFor(() => expect(heldLists, 'the lists are read again on coming back').not.toBeNull());
    expect(heldLists!.resolved).toBe(false);
    await waitFor(() => expect(progressOf(LIST_ID), 'counted from the answer while the read is held').toBe('0 of 5 done'));
    expect(progressOf(OTHER_ID)).toBe('2 of 3 done');

    // The read on coming back was a real one: the screen asked the server again.
    heldLists!.resolve({ status: 200, data: beforeTheUncheck });
    await settle();
    expect(fakeBackend.calls('GET', '/lists')).toHaveLength(3);
  });
});
