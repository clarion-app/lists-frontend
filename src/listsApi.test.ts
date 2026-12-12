import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The single-item endpoints of the real `listsApi` slice: each sends exactly
 * one request with the method, path and body the backend expects, and each
 * invalidates the `List` tag whatever the outcome, so a subscribed `getList`
 * fetches the list again and the screen shows what was saved.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, connectionFailure } from './testing/fakeBackend';
import { createTestStore } from './testing/renderWithStore';
import * as slice from './listsApi';
import { listsApi, type MovePlace, type ListType } from './listsApi';

const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';
const ITEM_ID = 'a1b2c3d4-0000-4000-8000-000000000002';

const LIST = {
  id: LIST_ID,
  name: 'Groceries',
  items: [{ id: ITEM_ID, name: 'Eggs' }],
};

type Endpoints = Record<string, { initiate: (arg?: unknown, options?: unknown) => unknown }>;
const endpoints = listsApi.endpoints as unknown as Endpoints;

/** Let RTK Query finish what it started (the mutation and any refetch). */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** A store subscribed to `getList(LIST_ID)`, after its first fetch. */
async function subscribedStore() {
  const store = createTestStore();
  fakeBackend.on('GET', `/lists/${LIST_ID}`, { status: 200, data: LIST });
  store.dispatch(endpoints.getList.initiate(LIST_ID) as never);
  await settle();
  expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(1);
  return store;
}

function sentRequests() {
  return fakeBackend.requests.filter((r) => r.method !== 'GET').map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

describe('listsApi single-item endpoints', () => {
  beforeEach(() => fakeBackend.reset());

  it('addItem sends POST /lists/{listId}/items with the name', async () => {
    const store = createTestStore();
    fakeBackend.on('POST', `/lists/${LIST_ID}/items`, { status: 201, data: { id: ITEM_ID, name: 'Bread' } });

    await store.dispatch(endpoints.addItem.initiate({ listId: LIST_ID, name: 'Bread' }) as never);

    expect(sentRequests()).toEqual([{ method: 'POST', path: `/lists/${LIST_ID}/items`, body: { name: 'Bread' } }]);
  });

  it('renameItem sends PATCH /lists/{listId}/items/{itemId} with the name', async () => {
    const store = createTestStore();
    fakeBackend.on('PATCH', `/lists/${LIST_ID}/items/${ITEM_ID}`, { status: 200, data: { id: ITEM_ID, name: 'Brown eggs' } });

    await store.dispatch(endpoints.renameItem.initiate({ listId: LIST_ID, itemId: ITEM_ID, name: 'Brown eggs' }) as never);

    expect(sentRequests()).toEqual([
      { method: 'PATCH', path: `/lists/${LIST_ID}/items/${ITEM_ID}`, body: { name: 'Brown eggs' } },
    ]);
  });

  it('removeItem sends DELETE /lists/{listId}/items/{itemId} with no body', async () => {
    const store = createTestStore();
    fakeBackend.on('DELETE', `/lists/${LIST_ID}/items/${ITEM_ID}`, { status: 204 });

    await store.dispatch(endpoints.removeItem.initiate({ listId: LIST_ID, itemId: ITEM_ID }) as never);

    expect(sentRequests()).toEqual([{ method: 'DELETE', path: `/lists/${LIST_ID}/items/${ITEM_ID}`, body: undefined }]);
  });

  const cases: Array<[string, string, string, unknown]> = [
    ['addItem', 'POST', `/lists/${LIST_ID}/items`, { listId: LIST_ID, name: 'Bread' }],
    ['renameItem', 'PATCH', `/lists/${LIST_ID}/items/${ITEM_ID}`, { listId: LIST_ID, itemId: ITEM_ID, name: 'Brown eggs' }],
    ['removeItem', 'DELETE', `/lists/${LIST_ID}/items/${ITEM_ID}`, { listId: LIST_ID, itemId: ITEM_ID }],
  ];

  for (const [name, method, path, arg] of cases) {
    it(`${name} makes a subscribed getList fetch again after a success`, async () => {
      const store = await subscribedStore();
      fakeBackend.on(method, path, { status: method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200, data: { id: ITEM_ID, name: 'x' } });

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls(method, path)).toHaveLength(1);
      expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(2);
    });

    it(`${name} makes a subscribed getList fetch again after an HTTP failure`, async () => {
      const store = await subscribedStore();
      fakeBackend.on(method, path, { status: 404, data: { message: 'No item with this id in this list.' } });

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls(method, path)).toHaveLength(1);
      expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(2);
    });

    it(`${name} makes a subscribed getList fetch again after a connection failure`, async () => {
      const store = await subscribedStore();
      fakeBackend.on(method, path, connectionFailure());

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls(method, path)).toHaveLength(1);
      expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(2);
    });
  }

  it('keeps the existing endpoints and hooks and adds the three single-item hooks', () => {
    for (const endpoint of ['getLists', 'getList', 'createList', 'updateList', 'deleteList', 'cloneList', 'addItem', 'renameItem', 'removeItem']) {
      expect(endpoints[endpoint], `endpoint ${endpoint}`).toBeDefined();
    }
    const exported = slice as unknown as Record<string, unknown>;
    for (const hook of [
      'useGetListsQuery',
      'useGetListQuery',
      'useCreateListMutation',
      'useUpdateListMutation',
      'useDeleteListMutation',
      'useCloneListMutation',
      'useAddItemMutation',
      'useRenameItemMutation',
      'useRemoveItemMutation',
    ]) {
      expect(typeof exported[hook], `hook ${hook}`).toBe('function');
    }
  });
});

describe('listsApi moveItem', () => {
  const MILK = { id: 'a1b2c3d4-0000-4000-8000-000000000001', name: 'Milk' };
  const EGGS = { id: 'a1b2c3d4-0000-4000-8000-000000000002', name: 'Eggs' };
  const BREAD = { id: 'a1b2c3d4-0000-4000-8000-000000000003', name: 'Bread' };
  const MOVE_URL = `/lists/${LIST_ID}/items/${BREAD.id}/move`;
  const SAVED: ListType = { id: LIST_ID, name: 'Groceries', items: [MILK, EGGS, BREAD] };
  const MOVED: ListType = { id: LIST_ID, name: 'Groceries', items: [BREAD, MILK, EGGS] };

  beforeEach(() => fakeBackend.reset());

  async function storeShowingSaved() {
    const store = createTestStore();
    fakeBackend.on('GET', `/lists/${LIST_ID}`, { status: 200, data: SAVED });
    store.dispatch(endpoints.getList.initiate(LIST_ID) as never);
    await settle();
    expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(1);
    return store;
  }

  function cachedList(store: ReturnType<typeof createTestStore>): unknown {
    return listsApi.endpoints.getList.select(LIST_ID)(store.getState()).data;
  }

  const places: MovePlace[] = [{ to: 'first' }, { to: 'last' }, { before: MILK.id }, { after: EGGS.id }];

  for (const place of places) {
    it(`sends POST /lists/{listId}/items/{itemId}/move with the body ${JSON.stringify(place)}`, async () => {
      const store = createTestStore();
      fakeBackend.on('POST', MOVE_URL, { status: 200, data: MOVED });

      await store.dispatch(endpoints.moveItem.initiate({ listId: LIST_ID, itemId: BREAD.id, place }) as never);

      expect(fakeBackend.requests.map((r) => ({ method: r.method, path: r.path, body: r.body }))).toEqual([
        { method: 'POST', path: MOVE_URL, body: place },
      ]);
    });
  }

  it('writes the answer into the cached getList and fetches nothing after a success', async () => {
    const store = await storeShowingSaved();
    expect(cachedList(store)).toEqual(SAVED);
    fakeBackend.on('POST', MOVE_URL, { status: 200, data: MOVED });

    await store.dispatch(endpoints.moveItem.initiate({ listId: LIST_ID, itemId: BREAD.id, place: { to: 'first' } }) as never);
    await settle();

    expect(fakeBackend.calls('POST', MOVE_URL)).toHaveLength(1);
    expect(cachedList(store)).toEqual(MOVED);
    expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(1);
  });

  it('makes a subscribed getList fetch again after an HTTP failure', async () => {
    const store = await storeShowingSaved();
    fakeBackend.on('POST', MOVE_URL, { status: 404, data: { message: 'No item with this id in this list.' } });

    await store.dispatch(endpoints.moveItem.initiate({ listId: LIST_ID, itemId: BREAD.id, place: { to: 'first' } }) as never);
    await settle();

    expect(fakeBackend.calls('POST', MOVE_URL)).toHaveLength(1);
    expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(2);
    expect(cachedList(store)).toEqual(SAVED);
  });

  it('makes a subscribed getList fetch again after a connection failure', async () => {
    const store = await storeShowingSaved();
    fakeBackend.on('POST', MOVE_URL, connectionFailure());

    await store.dispatch(endpoints.moveItem.initiate({ listId: LIST_ID, itemId: BREAD.id, place: { to: 'first' } }) as never);
    await settle();

    expect(fakeBackend.calls('POST', MOVE_URL)).toHaveLength(1);
    expect(fakeBackend.calls('GET', `/lists/${LIST_ID}`)).toHaveLength(2);
  });

  it('adds useMoveItemMutation and keeps every earlier endpoint and hook', () => {
    expect(endpoints.moveItem, 'endpoint moveItem').toBeDefined();
    const exported = slice as unknown as Record<string, unknown>;
    expect(typeof exported.useMoveItemMutation, 'hook useMoveItemMutation').toBe('function');
    for (const endpoint of ['getLists', 'getList', 'createList', 'updateList', 'deleteList', 'cloneList', 'addItem', 'renameItem', 'removeItem']) {
      expect(endpoints[endpoint], `endpoint ${endpoint}`).toBeDefined();
    }
  });
});

describe('listsApi check marks', () => {
  const MILK = { id: 'a1b2c3d4-0000-4000-8000-000000000001', name: 'Milk', done: false, done_at: null };
  const EGGS = { id: 'a1b2c3d4-0000-4000-8000-000000000002', name: 'Eggs', done: false, done_at: null };
  const OTHER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const SAVED: ListType = { id: LIST_ID, name: 'Groceries', items: [MILK, EGGS], progress: { done: 0, total: 2 } };
  const OTHER: ListType = {
    id: OTHER_ID,
    name: 'Hardware',
    items: [{ id: 'b1b2c3d4-0000-4000-8000-000000000001', name: 'Nails', done: true, done_at: '2026-12-11T08:00:00Z' }],
    progress: { done: 1, total: 1 },
  };
  const CHECKED: ListType = {
    id: LIST_ID,
    name: 'Groceries',
    items: [MILK, { ...EGGS, done: true, done_at: '2026-12-12T10:00:00Z' }],
    progress: { done: 1, total: 2 },
  };
  const LIST_URL = `/lists/${LIST_ID}`;

  const cases: Array<[string, string, unknown]> = [
    ['checkItem', `/lists/${LIST_ID}/items/${EGGS.id}/check`, { listId: LIST_ID, itemId: EGGS.id }],
    ['uncheckItem', `/lists/${LIST_ID}/items/${EGGS.id}/uncheck`, { listId: LIST_ID, itemId: EGGS.id }],
    ['uncheckAll', `/lists/${LIST_ID}/uncheck-all`, { listId: LIST_ID }],
  ];

  beforeEach(() => fakeBackend.reset());

  function cachedList(store: ReturnType<typeof createTestStore>): unknown {
    return listsApi.endpoints.getList.select(LIST_ID)(store.getState()).data;
  }

  function cachedLists(store: ReturnType<typeof createTestStore>): unknown {
    return listsApi.endpoints.getLists.select(null)(store.getState()).data;
  }

  /** A store subscribed to `getList(LIST_ID)` and, when asked, to `getLists(null)`, after their first fetches. */
  async function storeShowing(withLists: boolean) {
    const store = createTestStore();
    fakeBackend.on('GET', LIST_URL, { status: 200, data: SAVED });
    fakeBackend.on('GET', '/lists', { status: 200, data: [SAVED, OTHER] });
    store.dispatch(endpoints.getList.initiate(LIST_ID) as never);
    if (withLists) store.dispatch(endpoints.getLists.initiate(null) as never);
    await settle();
    expect(cachedList(store)).toEqual(SAVED);
    if (withLists) expect(cachedLists(store)).toEqual([SAVED, OTHER]);
    return store;
  }

  for (const [name, path, arg] of cases) {
    it(`${name} sends POST ${path.replace(LIST_ID, '{listId}').replace(EGGS.id, '{itemId}')} with no body`, async () => {
      const store = createTestStore();
      fakeBackend.on('POST', path, { status: 200, data: CHECKED });

      await store.dispatch(endpoints[name].initiate(arg) as never);

      expect(fakeBackend.requests.map((r) => ({ method: r.method, path: r.path, body: r.body }))).toEqual([
        { method: 'POST', path, body: undefined },
      ]);
    });

    it(`${name} writes the answer into getList and into the cached getLists entry, and fetches neither again`, async () => {
      const store = await storeShowing(true);
      fakeBackend.on('POST', path, { status: 200, data: CHECKED });

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls('POST', path)).toHaveLength(1);
      expect(cachedList(store)).toEqual(CHECKED);
      expect(cachedLists(store), 'the list with that id is replaced, the other kept').toEqual([CHECKED, OTHER]);
      expect(fakeBackend.calls('GET', LIST_URL)).toHaveLength(1);
      expect(fakeBackend.calls('GET', '/lists')).toHaveLength(1);
    });

    it(`${name} writes the answer into getList and reads no lists when no getLists entry is cached`, async () => {
      const store = await storeShowing(false);
      fakeBackend.on('POST', path, { status: 200, data: CHECKED });

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(cachedList(store)).toEqual(CHECKED);
      expect(cachedLists(store)).toBeUndefined();
      expect(fakeBackend.calls('GET', LIST_URL)).toHaveLength(1);
      expect(fakeBackend.calls('GET', '/lists')).toHaveLength(0);
    });

    it(`${name} makes a subscribed getList fetch again after an HTTP failure`, async () => {
      const store = await storeShowing(false);
      fakeBackend.on('POST', path, { status: 503, data: { message: 'The change could not be saved. Nothing was changed.' } });

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls('POST', path)).toHaveLength(1);
      expect(fakeBackend.calls('GET', LIST_URL)).toHaveLength(2);
      expect(cachedList(store)).toEqual(SAVED);
    });

    it(`${name} makes a subscribed getList fetch again after a connection failure`, async () => {
      const store = await storeShowing(false);
      fakeBackend.on('POST', path, connectionFailure());

      await store.dispatch(endpoints[name].initiate(arg) as never);
      await settle();

      expect(fakeBackend.calls('POST', path)).toHaveLength(1);
      expect(fakeBackend.calls('GET', LIST_URL)).toHaveLength(2);
    });
  }

  it('moveItem now also replaces the list in the cached getLists entry, with no following GET', async () => {
    const store = await storeShowing(true);
    const moved: ListType = { id: LIST_ID, name: 'Groceries', items: [EGGS, MILK], progress: { done: 0, total: 2 } };
    const moveUrl = `/lists/${LIST_ID}/items/${EGGS.id}/move`;
    fakeBackend.on('POST', moveUrl, { status: 200, data: moved });

    await store.dispatch(endpoints.moveItem.initiate({ listId: LIST_ID, itemId: EGGS.id, place: { to: 'first' } }) as never);
    await settle();

    expect(cachedList(store)).toEqual(moved);
    expect(cachedLists(store)).toEqual([moved, OTHER]);
    expect(fakeBackend.calls('GET', LIST_URL)).toHaveLength(1);
    expect(fakeBackend.calls('GET', '/lists')).toHaveLength(1);
  });

  it('exports the three check mark hooks and keeps every earlier endpoint and hook', () => {
    const exported = slice as unknown as Record<string, unknown>;
    for (const endpoint of ['checkItem', 'uncheckItem', 'uncheckAll']) {
      expect(endpoints[endpoint], `endpoint ${endpoint}`).toBeDefined();
    }
    for (const hook of ['useCheckItemMutation', 'useUncheckItemMutation', 'useUncheckAllMutation']) {
      expect(typeof exported[hook], `hook ${hook}`).toBe('function');
    }
    for (const endpoint of ['getLists', 'getList', 'createList', 'updateList', 'deleteList', 'cloneList', 'addItem', 'renameItem', 'removeItem', 'moveItem']) {
      expect(endpoints[endpoint], `endpoint ${endpoint}`).toBeDefined();
    }
    for (const hook of [
      'useGetListsQuery',
      'useGetListQuery',
      'useCreateListMutation',
      'useUpdateListMutation',
      'useDeleteListMutation',
      'useCloneListMutation',
      'useAddItemMutation',
      'useRenameItemMutation',
      'useRemoveItemMutation',
      'useMoveItemMutation',
    ]) {
      expect(typeof exported[hook], `hook ${hook}`).toBe('function');
    }
  });
});
