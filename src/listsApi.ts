import { createApi } from '@reduxjs/toolkit/query/react';
import { createBaseQuery } from '@clarion-app/frontend-base';
import { backend } from './config';

export interface ListItemType {
  id: string;
  name: string;
  /** The item's stored place; informational only, the server's array order is the list's order. */
  position?: number | null;
  item_list_id?: string;
  /** Whether the item is checked off. */
  done?: boolean;
  /** Completion time, ISO 8601 UTC ("2026-12-12T10:00:00Z"), or null when not done. */
  done_at?: string | null;
}

/** How many of a list's items are checked off, of how many. */
export interface ListProgress {
  done: number;
  total: number;
}

export interface ListType {
  id: string;
  name: string;
  items: ListItemType[];
  progress?: ListProgress;
}

/** The arguments of every change that answers the whole list: at least the list's id. */
type ListChange = { listId: string };

/**
 * After a change that answers the whole list, write that answer into the
 * cached list and, when the lists are cached, into their copy of it, so
 * neither is read again. A failed change invalidates the list instead (see
 * the endpoints' invalidatesTags).
 */
async function writeListAnswer(
  { listId }: ListChange,
  {
    dispatch,
    queryFulfilled,
  }: { dispatch: (action: unknown) => unknown; queryFulfilled: Promise<{ data: ListType }> },
): Promise<void> {
  let answer: ListType;
  try {
    ({ data: answer } = await queryFulfilled);
  } catch {
    return;
  }
  dispatch(listsApi.util.updateQueryData('getList', listId, () => answer));
  dispatch(
    listsApi.util.updateQueryData('getLists', null, (lists) =>
      lists.map((list) => (list.id === answer.id ? answer : list)),
    ),
  );
}

/** Refetch the list only when the change failed; a success has already written its answer. */
const invalidateOnFailure = (_result: unknown, error: unknown) => (error ? (['List'] as const) : []);

/** Where a moved item goes: first, last, or just before or after another item of the list. */
export type MovePlace = { to: 'first' | 'last' } | { before: string } | { after: string };

export const listsApi = createApi({
  reducerPath: 'listsApi',
  baseQuery: createBaseQuery({ routePrefix: '/api/clarion-app/lists', backendConfig: backend }),
  tagTypes: ['List'],
  endpoints: (builder) => ({
    getLists: builder.query<ListType[], null>({
      query: () => '/lists',
      providesTags: ['List'],
    }),
    getList: builder.query<ListType, string>({
      query: (id) => `/lists/${id}`,
      providesTags: ['List'],
    }),
    createList: builder.mutation<ListType, Partial<ListType>>({
      query: (list) => ({
        url: '/lists',
        method: 'POST',
        body: list,
      }),
      invalidatesTags: ['List'],
    }),
    updateList: builder.mutation<ListType, { id: string; list: Partial<ListType> }>({
      query: ({ id, list }) => ({
        url: `/lists/${id}`,
        method: 'PUT',
        body: list,
      }),
      invalidatesTags: ['List'],
    }),
    deleteList: builder.mutation<void, string>({
      query: (id) => ({
        url: `/lists/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['List'],
    }),
    // The three single-item changes invalidate the list whatever the outcome
    // (RTK Query applies a static tag list after a failure too), so the screen
    // always shows the list as it is saved.
    addItem: builder.mutation<ListItemType, { listId: string; name: string }>({
      query: ({ listId, name }) => ({
        url: `/lists/${listId}/items`,
        method: 'POST',
        body: { name },
      }),
      invalidatesTags: ['List'],
    }),
    renameItem: builder.mutation<ListItemType, { listId: string; itemId: string; name: string }>({
      query: ({ listId, itemId, name }) => ({
        url: `/lists/${listId}/items/${itemId}`,
        method: 'PATCH',
        body: { name },
      }),
      invalidatesTags: ['List'],
    }),
    removeItem: builder.mutation<void, { listId: string; itemId: string }>({
      query: ({ listId, itemId }) => ({
        url: `/lists/${listId}/items/${itemId}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['List'],
    }),
    // A move, a check, an uncheck and Uncheck all each answer the whole list
    // as saved. That answer goes straight into the cache, so a long list is
    // not read again after every change; only a failed change refetches, to
    // show the list as saved.
    moveItem: builder.mutation<ListType, { listId: string; itemId: string; place: MovePlace }>({
      query: ({ listId, itemId, place }) => ({
        url: `/lists/${listId}/items/${itemId}/move`,
        method: 'POST',
        body: place,
      }),
      onQueryStarted: writeListAnswer,
      invalidatesTags: invalidateOnFailure,
    }),
    checkItem: builder.mutation<ListType, { listId: string; itemId: string }>({
      query: ({ listId, itemId }) => ({
        url: `/lists/${listId}/items/${itemId}/check`,
        method: 'POST',
      }),
      onQueryStarted: writeListAnswer,
      invalidatesTags: invalidateOnFailure,
    }),
    uncheckItem: builder.mutation<ListType, { listId: string; itemId: string }>({
      query: ({ listId, itemId }) => ({
        url: `/lists/${listId}/items/${itemId}/uncheck`,
        method: 'POST',
      }),
      onQueryStarted: writeListAnswer,
      invalidatesTags: invalidateOnFailure,
    }),
    uncheckAll: builder.mutation<ListType, { listId: string }>({
      query: ({ listId }) => ({
        url: `/lists/${listId}/uncheck-all`,
        method: 'POST',
      }),
      onQueryStarted: writeListAnswer,
      invalidatesTags: invalidateOnFailure,
    }),
    cloneList: builder.mutation<ListType, string>({
      query: (id) => ({
        url: `/lists/${id}/clone`,
        method: 'POST',
      }),
      invalidatesTags: ['List'],
    }),
  }),
});

export const {
  useGetListsQuery,
  useGetListQuery,
  useCreateListMutation,
  useUpdateListMutation,
  useDeleteListMutation,
  useCloneListMutation,
  useAddItemMutation,
  useRenameItemMutation,
  useRemoveItemMutation,
  useMoveItemMutation,
  useCheckItemMutation,
  useUncheckItemMutation,
  useUncheckAllMutation,
} = listsApi;
