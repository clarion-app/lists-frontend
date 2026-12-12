import { useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  useGetListQuery,
  useAddItemMutation,
  useRenameItemMutation,
  useRemoveItemMutation,
} from './listsApi';

const NEEDS_A_NAME = 'An item needs a name.';
const TOO_LONG = 'A name can be at most 255 characters.';
const MAX_CHARACTERS = 255;

const NOT_SAVED = {
  add: 'The item was not added.',
  rename: 'The item was not renamed.',
  remove: 'The item was not removed.',
} as const;

type Change = keyof typeof NOT_SAVED;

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

const List = () => {
  const { id } = useParams<{ id: string }>();
  const { data: list, error, isLoading } = useGetListQuery(id!);
  const [addItem] = useAddItemMutation();
  const [renameItem] = useRenameItemMutation();
  const [removeItem] = useRemoveItemMutation();
  const [newItemName, setNewItemName] = useState('');
  const [editItem, setEditItem] = useState<{ id: string; name: string } | null>(null);
  /** The screen's own refusal, shown with the input it concerns. */
  const [refusal, setRefusal] = useState<{ input: 'add' | 'rename'; message: string } | null>(null);
  /** The last failed change, until the next successful one. */
  const [failure, setFailure] = useState<string | null>(null);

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
        {list?.items.map((item) => (
        <div key={item.id} className="mb-2">
            {editItem && editItem.id === item.id ? (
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
                <div className="cell is-size-4 is-half">{item.name}</div>
                <div className="cell">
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
        ))}
    </div>
  );
};

export default List;
