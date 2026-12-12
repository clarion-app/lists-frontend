import { createApi } from '@reduxjs/toolkit/query/react';
import { createBaseQuery } from '@clarion-app/frontend-base';
import { backend } from './config';

export interface ListItemType {
  id: string;
  name: string;
  /** The item's stored place; informational only, the server's array order is the list's order. */
  position?: number | null;
  item_list_id?: string;
}

export interface ListType {
  id: string;
  name: string;
  items: ListItemType[];
}

/** Where a moved item goes: first, last, or just before or after another item of the list. */
export type MovePlace = { to: 'first' | 'last' } | { before: string } | { after: string };

export const listsApi = createApi({
  reducerPath: 'listsApi',
  baseQuery: createBaseQuery({ routePrefix: '/api/clarion-app/lists', backendConfig: backend }),
  tagTypes: ['List'],
  endpoints: (builder) => ({
    getLists: builder.query({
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
    // A move answers the whole list in its saved order. That answer goes
    // straight into the cached list, so a long list is not read again after
    // every move; only a failed move refetches, to show the list as saved.
    moveItem: builder.mutation<ListType, { listId: string; itemId: string; place: MovePlace }>({
      query: ({ listId, itemId, place }) => ({
        url: `/lists/${listId}/items/${itemId}/move`,
        method: 'POST',
        body: place,
      }),
      async onQueryStarted({ listId }, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled;
          dispatch(listsApi.util.updateQueryData('getList', listId, () => data));
        } catch {
          // A failed move invalidates the list instead (see invalidatesTags).
        }
      },
      invalidatesTags: (_result, error) => (error ? ['List'] : []),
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
} = listsApi;
