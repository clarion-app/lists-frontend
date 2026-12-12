import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';

/**
 * Progress on the Lists screen: each list row shows how many of its items are
 * checked off ("3 of 8 done", or "No items"), from the server's `progress`, or
 * counted from the items when a server without check marks answers. The
 * screen reads the lists again each time it is opened, and a check made on the
 * List screen is already counted when the person comes back, before that read
 * is answered.
 *
 * Both manifest routes are rendered in one router with one store, as the host
 * mounts them; a link outside the routes stands in for the host's menu.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, holdReply, type HeldReply } from './testing/fakeBackend';
import { createTestStore } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');
const Lists = exportsOfIndex['Lists'] as React.ComponentType;
const List = exportsOfIndex['List'] as React.ComponentType;

type Item = { id: string; name: string; done?: boolean; done_at?: string | null };
type Progress = { done: number; total: number };
type ListAnswer = { id: string; name: string; items: Item[]; progress?: Progress };

const EMPTY_ID = '10000000-0000-4000-8000-000000000001';
const NONE_ID = '20000000-0000-4000-8000-000000000002';
const SOME_ID = '30000000-0000-4000-8000-000000000003';
const ALL_ID = '40000000-0000-4000-8000-000000000004';

/** `count` items, the first `done` of them checked off. */
function items(prefix: string, count: number, done: number): Item[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    name: `Item ${i + 1}`,
    done: i < done,
    done_at: i < done ? '2026-12-12T10:00:00Z' : null,
  }));
}

function answer(id: string, name: string, list: Item[], withProgress = true): ListAnswer {
  const body: ListAnswer = { id, name, items: list };
  if (withProgress) body.progress = { done: list.filter((i) => i.done === true).length, total: list.length };
  return body;
}

function progressOf(listId: string): string {
  return screen.getByTestId(`progress-${listId}`).textContent ?? '';
}

/** Let the slice and the components finish what they started. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

/** Both screens under one router and one store, entered on the Lists screen. */
function renderApp() {
  const store = createTestStore();
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/clarion-app/lists']}>
      <Provider store={store}>
        <Link to="/clarion-app/lists">Back to the lists</Link>
        <Routes>
          <Route path="/clarion-app/lists" element={<Lists />} />
          <Route path="/clarion-app/lists/:id" element={<List />} />
        </Routes>
      </Provider>
    </MemoryRouter>,
  );
  return { store, user };
}

describe('Lists screen: progress', () => {
  beforeEach(() => fakeBackend.reset());

  it('shows each list\'s progress from the server: No items, 0 of 8, 3 of 8 and 8 of 8 done', async () => {
    fakeBackend.on('GET', '/lists', {
      status: 200,
      data: [
        answer(EMPTY_ID, 'Empty', []),
        answer(NONE_ID, 'None done', items('20000000', 8, 0)),
        answer(SOME_ID, 'Some done', items('30000000', 8, 3)),
        answer(ALL_ID, 'All done', items('40000000', 8, 8)),
      ],
    });
    renderApp();
    await screen.findByText('All done');

    expect(progressOf(EMPTY_ID)).toBe('No items');
    expect(progressOf(NONE_ID)).toBe('0 of 8 done');
    expect(progressOf(SOME_ID)).toBe('3 of 8 done');
    expect(progressOf(ALL_ID)).toBe('8 of 8 done');
  });

  it('uses the server\'s progress when it gives one', async () => {
    // Items as a long list's answer might trim them: the stated progress is what counts.
    fakeBackend.on('GET', '/lists', {
      status: 200,
      data: [{ id: SOME_ID, name: 'Some done', items: items('30000000', 2, 1), progress: { done: 3, total: 8 } }],
    });
    renderApp();
    await screen.findByText('Some done');

    expect(progressOf(SOME_ID)).toBe('3 of 8 done');
  });

  it('counts from the items when a server without check marks answers no progress', async () => {
    fakeBackend.on('GET', '/lists', {
      status: 200,
      data: [
        answer(SOME_ID, 'Some done', items('30000000', 5, 2), false),
        answer(EMPTY_ID, 'Empty', [], false),
        // Items with no `done` at all, as a server from before check marks sends them.
        { id: NONE_ID, name: 'Old server', items: [{ id: 'a', name: 'Milk' }, { id: 'b', name: 'Eggs' }] },
      ],
    });
    renderApp();
    await screen.findByText('Old server');

    expect(progressOf(SOME_ID)).toBe('2 of 5 done');
    expect(progressOf(EMPTY_ID)).toBe('No items');
    expect(progressOf(NONE_ID)).toBe('0 of 2 done');
  });

  it('shows a check made on the List screen at once on coming back, before the lists are read again', async () => {
    let groceries: Item[] = items('50000000', 3, 0).map((item, i) => ({ ...item, name: ['Milk', 'Eggs', 'Bread'][i] }));
    const GROCERIES_ID = '50000000-0000-4000-8000-000000000000';
    const hardware = answer(NONE_ID, 'Hardware', items('20000000', 2, 1));
    let heldLists: HeldReply | null = null;
    let holdTheListsRead = false;
    fakeBackend.on('GET', '/lists', () => {
      const before = { status: 200, data: [answer(GROCERIES_ID, 'Groceries', groceries.map((i) => ({ ...i }))), hardware] };
      if (!holdTheListsRead) return before;
      heldLists = holdReply();
      return heldLists.promise;
    });
    fakeBackend.on('GET', `/lists/${GROCERIES_ID}`, () => ({ status: 200, data: answer(GROCERIES_ID, 'Groceries', groceries) }));
    const eggs = groceries[1];
    fakeBackend.on('POST', `/lists/${GROCERIES_ID}/items/${eggs.id}/check`, () => {
      groceries = groceries.map((i) => (i.id === eggs.id ? { ...i, done: true, done_at: '2026-12-12T15:30:00Z' } : i));
      return { status: 200, data: answer(GROCERIES_ID, 'Groceries', groceries) };
    });
    const { user } = renderApp();
    await screen.findByText('Groceries');
    expect(progressOf(GROCERIES_ID)).toBe('0 of 3 done');
    // What the lists read would answer had nothing been checked since.
    const beforeTheCheck = [answer(GROCERIES_ID, 'Groceries', groceries.map((i) => ({ ...i }))), hardware];

    await user.click(screen.getByText('Groceries'));
    const box = await screen.findByRole('checkbox', { name: 'Eggs (2 of 3) done' });
    await user.click(box);
    await waitFor(() => expect(fakeBackend.calls('POST', `/lists/${GROCERIES_ID}/items/${eggs.id}/check`)).toHaveLength(1));
    await settle();

    holdTheListsRead = true;
    await user.click(screen.getByText('Back to the lists'));
    await screen.findByTestId(`progress-${GROCERIES_ID}`);

    await waitFor(() => expect(heldLists, 'the lists are read again on coming back').not.toBeNull());
    expect(heldLists!.resolved).toBe(false);
    expect(progressOf(GROCERIES_ID), 'counted from the check\'s answer while the read is held').toBe('1 of 3 done');
    expect(progressOf(NONE_ID)).toBe('1 of 2 done');

    // The read on coming back was a real one: the screen asked the server again.
    heldLists!.resolve({ status: 200, data: beforeTheCheck });
    await settle();
    expect(fakeBackend.calls('GET', '/lists')).toHaveLength(2);
  });

  it('reads the lists again each time the screen is opened, even when they are cached', async () => {
    const GROCERIES_ID = '50000000-0000-4000-8000-000000000000';
    const groceries = answer(GROCERIES_ID, 'Groceries', items('50000000', 2, 0));
    fakeBackend.on('GET', '/lists', { status: 200, data: [groceries] });
    fakeBackend.on('GET', `/lists/${GROCERIES_ID}`, { status: 200, data: groceries });
    const { user } = renderApp();
    await screen.findByText('Groceries');
    expect(fakeBackend.calls('GET', '/lists')).toHaveLength(1);

    await user.click(screen.getByText('Groceries'));
    await screen.findByText('Item 1');
    await user.click(screen.getByText('Back to the lists'));
    await screen.findByText('Groceries');
    await settle();

    expect(fakeBackend.calls('GET', '/lists')).toHaveLength(2);
  });
});
