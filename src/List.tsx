import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useStore } from 'react-redux';
import { progressText } from './progress';
import {
  listsApi,
  useGetListQuery,
  useAddItemMutation,
  useRenameItemMutation,
  useRemoveItemMutation,
  useMoveItemMutation,
  useCheckItemMutation,
  useUncheckItemMutation,
  useUncheckAllMutation,
  type ListItemType,
  type MovePlace,
} from './listsApi';

const NEEDS_A_NAME = 'An item needs a name.';
const TOO_LONG = 'A name can be at most 255 characters.';
const MAX_CHARACTERS = 255;

const NOT_SAVED = {
  add: 'The item was not added.',
  rename: 'The item was not renamed.',
  remove: 'The item was not removed.',
  move: 'The item was not moved.',
  check: 'The item was not checked off.',
  uncheck: 'The item was not unchecked.',
  uncheckAll: 'The check marks were not cleared.',
} as const;

type Change = keyof typeof NOT_SAVED;

/**
 * A change sent through the one queue: moves and check marks go to the server
 * one at a time, in the order the person made them.
 */
type QueuedChange =
  | { kind: 'move'; listId: string; itemId: string; place: MovePlace }
  | { kind: 'check'; listId: string; itemId: string }
  | { kind: 'uncheck'; listId: string; itemId: string }
  | { kind: 'uncheckAll'; listId: string };

/** How a completion time is shown: the date and the time of day, in the person's own zone and language. */
const DONE_TIME_FORMAT: Intl.DateTimeFormatOptions & { dateStyle: 'medium'; timeStyle: 'short' } = {
  dateStyle: 'medium',
  timeStyle: 'short',
};

function doneTimeText(doneAt: string): string {
  return new Date(doneAt).toLocaleString(undefined, DONE_TIME_FORMAT);
}

/**
 * Why a name cannot be sent, or null when it can. Length is counted in
 * characters (code points), as the server counts it, so a name made of
 * four-byte characters is judged the same way on both sides.
 */
function nameRefusal(name: string): string | null {
  if (name.trim() === '') return NEEDS_A_NAME;
  if ([...name].length > MAX_CHARACTERS) return TOO_LONG;
  return null;
}

/** The server's own message in an error body: the first field's first error, else its message. */
function serverMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const { errors, message } = data as { errors?: unknown; message?: unknown };
  if (errors && typeof errors === 'object') {
    const first = Object.values(errors as Record<string, unknown>)[0];
    if (Array.isArray(first) && typeof first[0] === 'string' && first[0] !== '') return first[0];
  }
  if (typeof message === 'string' && message !== '') return message;
  return null;
}

/** The detail added after the "not saved" sentence, chosen by the kind of error. */
function failureDetail(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const { status, originalStatus, data } = error as { status?: unknown; originalStatus?: unknown; data?: unknown };
  if (status === 'FETCH_ERROR' || status === 'TIMEOUT_ERROR') return 'The connection failed.';
  if (typeof status === 'number' || typeof originalStatus === 'number') return serverMessage(data);
  return null;
}

function failureText(change: Change, error: unknown): string {
  const detail = failureDetail(error);
  return detail === null ? NOT_SAVED[change] : `${NOT_SAVED[change]} ${detail}`;
}

/**
 * The items in the shown order: the ids the order names, in that order, then
 * any item it does not name (added meanwhile). Ids no longer in the list are
 * skipped.
 */
function inShownOrder(items: ListItemType[], order: string[] | null): ListItemType[] {
  if (order === null) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const named = new Set(order);
  const shown: ListItemType[] = [];
  for (const itemId of order) {
    const item = byId.get(itemId);
    if (item) shown.push(item);
  }
  return [...shown, ...items.filter((item) => !named.has(item.id))];
}

/** Where an item put at `index` of `order` goes, said to the server: first, or after the item now above it. */
function placeAt(order: string[], index: number): MovePlace {
  return index === 0 ? { to: 'first' } : { after: order[index - 1] };
}

type Direction = 'up' | 'down';

/**
 * The drop indicator itself: a line along the edge of the target row where the
 * dragged item will land (top edge: just before it; bottom edge: just after
 * it). Drawn inline, because the package ships no stylesheet and the host's
 * styles know nothing of the target classes; an inset shadow moves nothing on
 * the page.
 */
const DROP_LINE = {
  before: { boxShadow: 'inset 0 3px 0 0 #485fc7' },
  after: { boxShadow: 'inset 0 -3px 0 0 #485fc7' },
} as const;

/**
 * A done state shown over the cached list: whether the item is done and when.
 * The two are kept apart because the server can answer an item as done with
 * no time (a stored time it cannot read).
 */
type ShownDone = { done: boolean; doneAt: string | null };

/**
 * The items with the done states the person made shown over them: an id the
 * overlay names takes its done state and time.
 */
function withShownDone(items: ListItemType[], shownDone: Map<string, ShownDone> | null): ListItemType[] {
  if (shownDone === null) return items;
  return items.map((item) => {
    const shown = shownDone.get(item.id);
    if (shown === undefined) return item;
    return { ...item, done: shown.done, done_at: shown.done ? shown.doneAt : null };
  });
}

/**
 * After the changes have all been answered, the list request that might still
 * bring an older order: the one current when the last answer was written.
 * Its result is from before that answer whenever it was still in flight then.
 */
type Settling = { requestId: string | undefined; wasInFlight: boolean; refetched: boolean };

const List = () => {
  const { id } = useParams<{ id: string }>();
  const { data: list, error, isLoading, requestId, isFetching, refetch } = useGetListQuery(id!, {
    refetchOnMountOrArgChange: true,
  });
  const store = useStore();
  const [addItem] = useAddItemMutation();
  const [renameItem] = useRenameItemMutation();
  const [removeItem] = useRemoveItemMutation();
  const [moveItem] = useMoveItemMutation();
  const [checkItem] = useCheckItemMutation();
  const [uncheckItem] = useUncheckItemMutation();
  const [uncheckAll] = useUncheckAllMutation();
  /** The order the person made, shown over the cached list until the server's answer can be shown. */
  const [shownOrder, setShownOrder] = useState<string[] | null>(null);
  /** The done states the person made (item id → done and time), shown the same way. */
  const [shownDone, setShownDone] = useState<Map<string, ShownDone> | null>(null);
  /** Changes made but not yet sent, in the order made. */
  const queue = useRef<QueuedChange[]>([]);
  const sending = useRef(false);
  const [settling, setSettling] = useState<Settling | null>(null);
  /** The move control to focus after a move made with it. */
  const [focusAfterMove, setFocusAfterMove] = useState<{ itemId: string; direction: Direction } | null>(null);
  const moveControls = useRef(new Map<string, HTMLButtonElement>());
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ itemId: string; side: 'before' | 'after' } | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [editItem, setEditItem] = useState<{ id: string; name: string } | null>(null);
  /** The screen's own refusal, shown with the input it concerns. */
  const [refusal, setRefusal] = useState<{ input: 'add' | 'rename'; message: string } | null>(null);
  /** The last failed change, until the next successful one. */
  const [failure, setFailure] = useState<string | null>(null);
  /**
   * While Uncheck all is being asked about: the list it was asked of and how
   * many check marks were shown when it was asked. The host keeps this screen
   * mounted when another list is opened on it, so the question belongs to its
   * own list only.
   */
  const [asked, setUncheckAllAsked] = useState<{ listId: string; count: number } | null>(null);
  const uncheckAllAsked = asked !== null && asked.listId === id ? asked.count : null;
  /** Where focus goes once the Uncheck all question has closed. */
  const focusAfterQuestion = useRef<'opener' | 'progress' | null>(null);
  const uncheckAllOpener = useRef<HTMLButtonElement>(null);
  const questionCancel = useRef<HTMLButtonElement>(null);
  const progressLine = useRef<HTMLParagraphElement>(null);
  const questionId = useId();

  const succeeded = () => {
    setFailure(null);
    setRefusal(null);
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!list) return;
    const refused = nameRefusal(newItemName);
    if (refused !== null) {
      setRefusal({ input: 'add', message: refused });
      return;
    }
    const result = await addItem({ listId: list.id, name: newItemName });
    if ('error' in result) {
      setFailure(failureText('add', result.error));
      return;
    }
    setNewItemName('');
    succeeded();
  };

  const handleEditItem = (item: { id: string; name: string }) => {
    setEditItem({ id: item.id, name: item.name });
    if (refusal?.input === 'rename') setRefusal(null);
  };

  const handleCancelEdit = () => {
    setEditItem(null);
    if (refusal?.input === 'rename') setRefusal(null);
  };

  const handleSaveEditItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!list || !editItem) return;
    const refused = nameRefusal(editItem.name);
    if (refused !== null) {
      setRefusal({ input: 'rename', message: refused });
      return;
    }
    const result = await renameItem({ listId: list.id, itemId: editItem.id, name: editItem.name });
    // The editor closes whatever the outcome, so the saved name is what is shown.
    setEditItem(null);
    setRefusal((current) => (current?.input === 'rename' ? null : current));
    if ('error' in result) {
      setFailure(failureText('rename', result.error));
      return;
    }
    succeeded();
  };

  const handleDeleteItem = async (itemId: string) => {
    if (!list) return;
    const result = await removeItem({ listId: list.id, itemId });
    if ('error' in result) {
      setFailure(failureText('remove', result.error));
      return;
    }
    succeeded();
  };

  const items = withShownDone(inShownOrder(list?.items ?? [], shownOrder), shownDone);
  const doneCount = items.filter((item) => item.done === true).length;

  /** The list request in the store right now (the hook's copy may not have re-rendered yet). */
  const currentListRequest = () => {
    const state = listsApi.endpoints.getList.select(id!)(store.getState() as never);
    return { requestId: state.requestId, inFlight: state.status === 'pending' };
  };

  const send = (change: QueuedChange) => {
    switch (change.kind) {
      case 'move':
        return moveItem(change);
      case 'check':
        return checkItem(change);
      case 'uncheck':
        return uncheckItem(change);
      case 'uncheckAll':
        return uncheckAll(change);
    }
  };

  const sendChanges = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      while (queue.current.length > 0) {
        const next = queue.current.shift()!;
        const result = await send(next);
        if ('error' in result) {
          // The changes still waiting were made on top of this one.
          queue.current = [];
          setShownOrder(null);
          setShownDone(null);
          setSettling(null);
          setFailure(failureText(next.kind, result.error));
          return;
        }
        succeeded();
        if (queue.current.length === 0) {
          // Show the last answer as it is until the list in the cache can be trusted to match it.
          const request = currentListRequest();
          setShownOrder(result.data.items.map((item) => item.id));
          setShownDone(
            new Map(
              result.data.items.map((item) => [item.id, { done: item.done === true, doneAt: item.done_at ?? null }]),
            ),
          );
          setSettling({ requestId: request.requestId, wasInFlight: request.inFlight, refetched: false });
        }
      }
    } finally {
      sending.current = false;
    }
  };

  /** Show `itemId` at `newIndex` at once and queue the move that says so to the server. */
  const moveTo = (itemId: string, newIndex: number) => {
    if (!list) return;
    const order = items.map((item) => item.id);
    const others = order.filter((other) => other !== itemId);
    const next = [...others.slice(0, newIndex), itemId, ...others.slice(newIndex)];
    if (next.join('\n') === order.join('\n')) return;
    setShownOrder(next);
    setSettling(null);
    queue.current.push({ kind: 'move', listId: list.id, itemId, place: placeAt(next, newIndex) });
    void sendChanges();
  };

  /** Show `item` checked (with this browser's time until the answer gives the node's) or unchecked at once, and queue the change. */
  const toggleDone = (item: ListItemType) => {
    if (!list) return;
    const nowDone = item.done !== true;
    setShownDone((current) =>
      new Map(current ?? []).set(item.id, { done: nowDone, doneAt: nowDone ? new Date().toISOString() : null }),
    );
    setSettling(null);
    queue.current.push({ kind: nowDone ? 'check' : 'uncheck', listId: list.id, itemId: item.id });
    void sendChanges();
  };

  /** Close the Uncheck all question with nothing changed. */
  const cancelUncheckAll = () => {
    focusAfterQuestion.current = 'opener';
    setUncheckAllAsked(null);
  };

  /** Show every item unchecked at once and queue the one request that clears them on the server. */
  const confirmUncheckAll = () => {
    if (!list) return;
    focusAfterQuestion.current = 'progress';
    setUncheckAllAsked(null);
    setShownDone(new Map(items.map((item) => [item.id, { done: false, doneAt: null }])));
    setSettling(null);
    queue.current.push({ kind: 'uncheckAll', listId: list.id });
    void sendChanges();
  };

  // Opening the question puts focus on its Cancel; closing it puts focus back
  // on the button (cancelled) or on the progress line (confirmed, since the
  // button is then disabled).
  useEffect(() => {
    if (uncheckAllAsked !== null) {
      questionCancel.current?.focus();
      return;
    }
    // A question of another list (left open when this one was opened) is dropped.
    if (asked !== null) setUncheckAllAsked(null);
    const target = focusAfterQuestion.current;
    focusAfterQuestion.current = null;
    if (target === 'opener') uncheckAllOpener.current?.focus();
    else if (target === 'progress') progressLine.current?.focus();
  }, [uncheckAllAsked]);

  const moveOnePlace = (itemId: string, index: number, direction: Direction) => {
    moveTo(itemId, direction === 'up' ? index - 1 : index + 1);
    setFocusAfterMove({ itemId, direction });
  };

  // Once every change is answered, show the cached list (the last answer)
  // unless a list request from before that answer may still overwrite it:
  // then keep the answer's order and done states, fetch once more after that
  // request, and show the cache when a request made after the answer has
  // settled.
  useEffect(() => {
    if (settling === null) return;
    if (requestId !== settling.requestId) {
      if (!isFetching) {
        setShownOrder(null);
        setShownDone(null);
        setSettling(null);
      }
      return;
    }
    if (!settling.wasInFlight) {
      setShownOrder(null);
      setShownDone(null);
      setSettling(null);
      return;
    }
    if (isFetching || settling.refetched) return;
    setSettling({ ...settling, refetched: true });
    refetch();
  }, [settling, requestId, isFetching, refetch]);

  // A row moved in the page loses focus in some browsers, so focus the moved
  // item's control again: the same one, or the other when it is now disabled.
  useLayoutEffect(() => {
    if (focusAfterMove === null) return;
    const { itemId, direction } = focusAfterMove;
    const same = moveControls.current.get(`${itemId}:${direction}`);
    const other = moveControls.current.get(`${itemId}:${direction === 'up' ? 'down' : 'up'}`);
    if (same && !same.disabled) same.focus();
    else other?.focus();
    setFocusAfterMove(null);
  }, [focusAfterMove]);

  const moveControlRef = (key: string) => (button: HTMLButtonElement | null) => {
    if (button) moveControls.current.set(key, button);
    else moveControls.current.delete(key);
  };

  const endDrag = () => {
    setDragged(null);
    setDropTarget(null);
  };

  if (isLoading) return <div>Loading...</div>;
  // A refetch that got no answer (the connection dropped, say) keeps the list
  // last loaded, so the screen still shows it with the "not saved" alert. A
  // refetch the server refused (the list was removed elsewhere) no longer
  // shows that list as saved, but still says the change was not saved.
  const serverRefused = typeof (error as { status?: unknown } | undefined)?.status === 'number';
  if (error && (!list || list.id !== id || serverRefused)) {
    return (
      <div>
        {failure !== null && (
          <p role="alert" className="notification is-danger is-light">
            {failure}
          </p>
        )}
        <div>Error: {error.toString()}</div>
      </div>
    );
  }

  return (
    <div className="fixed-grid has-2-cols">
      <h1 className="title">List Manager - {list?.name}</h1>
      <p aria-live="polite" data-testid="list-progress" tabIndex={-1} ref={progressLine}>
        {progressText({ done: doneCount, total: items.length })}
      </p>
      <button
        type="button"
        ref={uncheckAllOpener}
        disabled={doneCount === 0}
        onClick={() => setUncheckAllAsked({ listId: id!, count: doneCount })}
        className="button is-small"
      >
        Uncheck all
      </button>
      {uncheckAllAsked !== null && (
        <div
          role="alertdialog"
          aria-labelledby={questionId}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              cancelUncheckAll();
            }
          }}
          className="notification is-warning is-light"
        >
          <p id={questionId}>
            {`Uncheck all items in "${list?.name ?? ''}"? This clears ${uncheckAllAsked} ${
              uncheckAllAsked === 1 ? 'check mark' : 'check marks'
            }.`}
          </p>
          <button type="button" onClick={confirmUncheckAll} className="button is-small is-danger mr-2">
            Uncheck all
          </button>
          <button type="button" ref={questionCancel} onClick={cancelUncheckAll} className="button is-small">
            Cancel
          </button>
        </div>
      )}
      {failure !== null && (
        <p role="alert" className="notification is-danger is-light">
          {failure}
        </p>
      )}
      <form onSubmit={handleAddItem} className="mb-4">
        <input
          type="text"
          value={newItemName}
          onChange={(e) => {
            setNewItemName(e.target.value);
            if (refusal?.input === 'add') setRefusal(null);
          }}
          placeholder="New item name"
          className="p-2 mr-2 is-3"
        />
        <button type="submit" className="button p-2">Add Item</button>
        {refusal?.input === 'add' && (
          <p role="alert" className="help is-danger">
            {refusal.message}
          </p>
        )}
      </form>
        {items.map((item, index) => {
          const beingRenamed = editItem !== null && editItem.id === item.id;
          const target = dropTarget?.itemId === item.id ? dropTarget.side : null;
          const targetClass = target !== null ? ` is-drop-target-${target}` : '';
          return (
        <div
          key={item.id}
          className={`mb-2${targetClass}`}
          style={target !== null ? DROP_LINE[target] : undefined}
          draggable={!beingRenamed}
          onDragStart={(e) => {
            if (beingRenamed) return;
            setDragged(item.id);
            e.dataTransfer.setData('text/plain', item.id);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            if (dragged === null || dragged === item.id) return;
            e.preventDefault();
            // Coming from above, the item lands just after this row; from below, just before it.
            const from = items.findIndex((other) => other.id === dragged);
            const side = from < index ? 'after' : 'before';
            if (dropTarget?.itemId !== item.id || dropTarget.side !== side) {
              setDropTarget({ itemId: item.id, side });
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            const moving = dragged;
            endDrag();
            if (moving !== null && moving !== item.id) moveTo(moving, index);
          }}
          onDragEnd={endDrag}
        >
            {/* Outside the rename and normal branches, so neither a check nor a rename remounts it and focus stays. */}
            <input
              type="checkbox"
              aria-label={`${item.name} (${index + 1} of ${items.length}) done`}
              checked={item.done === true}
              onChange={() => toggleDone(item)}
              className="mr-2"
            />
            {beingRenamed ? (
              <div className="grid">
              <form onSubmit={handleSaveEditItem}>
                <div className="cell">
                <input
                  type="text"
                  value={editItem.name}
                  onChange={(e) => {
                    setEditItem({ ...editItem, name: e.target.value });
                    if (refusal?.input === 'rename') setRefusal(null);
                  }}
                  className="p-2 mr-2"
                />
                {refusal?.input === 'rename' && (
                  <p role="alert" className="help is-danger">
                    {refusal.message}
                  </p>
                )}
                </div>
                <div className="cell">
                <button type="submit" className="p-2">Save</button>
                </div>
                <div className="cell">
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="p-2 ml-2"
                >
                  Cancel
                </button>
                </div>
              </form>
              </div>
            ) : (
              <div key={item.id} className="grid">
                <div className="cell is-size-4 is-half">
                  <span style={item.done ? { textDecoration: 'line-through' } : undefined}>{item.name}</span>
                  {item.done && item.done_at && (
                    <>
                      {' Done '}
                      <time dateTime={item.done_at}>{doneTimeText(item.done_at)}</time>
                    </>
                  )}
                </div>
                <div className="cell">
                <button
                  type="button"
                  ref={moveControlRef(`${item.id}:up`)}
                  aria-label={`Move ${item.name} (${index + 1} of ${items.length}) up`}
                  disabled={index === 0}
                  onClick={() => moveOnePlace(item.id, index, 'up')}
                  className="button is-small mr-1"
                >
                  ↑
                </button>
                <button
                  type="button"
                  ref={moveControlRef(`${item.id}:down`)}
                  aria-label={`Move ${item.name} (${index + 1} of ${items.length}) down`}
                  disabled={index === items.length - 1}
                  onClick={() => moveOnePlace(item.id, index, 'down')}
                  className="button is-small mr-2"
                >
                  ↓
                </button>
                <button
                  onClick={() => handleEditItem(item)}
                  className="button is-primary is-light is-small mr-2"
                >
                  Edit
                </button>
                <button
                  onClick={() => handleDeleteItem(item.id)}
                  className="button is-danger is-small"
                >
                  Delete
                </button>
                </div>
              </div>
            )}
          </div>
          );
        })}
    </div>
  );
};

export default List;
