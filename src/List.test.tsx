import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The List screen changes one item at a time: Add, Save (rename) and Delete
 * each send exactly one single-item request and never a whole-list save.
 * Items are shown in the order the server sent. A blank or over-long name is
 * refused on the screen without a request, and nothing the person typed or
 * pasted is cut. A failed change says which change failed and why, and the
 * list is fetched again so the screen shows what is saved.
 *
 * The real slice and the real component run through the manifest route; only
 * the transport under `createBaseQuery` is scripted.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend, connectionFailure, timeout, parsingError, type FakeReply } from './testing/fakeBackend';
import { renderAtRoute } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');
const List = exportsOfIndex['List'] as React.ComponentType;

const PATH = '/clarion-app/lists/:id';
const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';
const LIST_URL = `/lists/${LIST_ID}`;
const ITEMS_URL = `/lists/${LIST_ID}/items`;

// Server order is neither alphabetical nor by id.
const MILK = { id: 'c0000000-0000-4000-8000-000000000003', name: 'Milk' };
const BREAD = { id: 'a0000000-0000-4000-8000-000000000001', name: 'Bread' };
const APPLES = { id: 'b0000000-0000-4000-8000-000000000002', name: 'Apples' };

const NEEDS_A_NAME = 'An item needs a name.';
const TOO_LONG = 'A name can be at most 255 characters.';

/** A four-byte character: one code point, two UTF-16 units. */
const FOUR_BYTES = '\u{1F600}';

type Item = { id: string; name: string };

/** The list the fake server holds; GET answers it as it is at the time of the request. */
let serverItems: Item[];

function serveList(): void {
  fakeBackend.on('GET', LIST_URL, () => ({
    status: 200,
    data: { id: LIST_ID, name: 'Groceries', items: serverItems.map((i) => ({ ...i })) },
  }));
}

async function renderList() {
  const user = userEvent.setup();
  const view = renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);
  await screen.findByText('Milk');
  return { user, ...view };
}

/** The item names on screen, in screen order. */
function shownNames(): string[] {
  const names = new Set(serverItems.map((i) => i.name));
  return screen
    .queryAllByText((_, element) => element !== null && element.children.length === 0 && names.has(element.textContent ?? ''))
    .map((e) => e.textContent ?? '');
}

function addInput(): HTMLInputElement {
  return screen.getByPlaceholderText('New item name') as HTMLInputElement;
}

function addButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Add Item' });
}

/** The Edit button of the item shown at `index`. */
function editButton(index: number): HTMLElement {
  return screen.getAllByRole('button', { name: 'Edit' })[index];
}

function deleteButton(index: number): HTMLElement {
  return screen.getAllByRole('button', { name: 'Delete' })[index];
}

/** The open rename editor's input: the one text input that is not the add input. */
function renameInput(): HTMLInputElement {
  const others = screen.getAllByRole('textbox').filter((e) => e !== addInput());
  expect(others, 'exactly one rename editor is open').toHaveLength(1);
  return others[0] as HTMLInputElement;
}

function saveButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Save' });
}

function writes() {
  return fakeBackend.writes().map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

function getCount(): number {
  return fakeBackend.calls('GET', LIST_URL).length;
}

function alerts(): HTMLElement[] {
  return screen.queryAllByRole('alert');
}

describe('List screen', () => {
  beforeEach(() => {
    fakeBackend.reset();
    serverItems = [MILK, BREAD, APPLES];
    serveList();
  });

  // -----------------------------------------------------------------
  // order
  // -----------------------------------------------------------------

  it('shows the items in the order the server sent', async () => {
    await renderList();

    expect(shownNames()).toEqual(['Milk', 'Bread', 'Apples']);
  });

  // -----------------------------------------------------------------
  // one request per change
  // -----------------------------------------------------------------

  it('Add sends exactly one POST of the new item, no whole-list save, and clears the input', async () => {
    fakeBackend.on('POST', ITEMS_URL, (request) => {
      const created = { id: 'd0000000-0000-4000-8000-000000000004', name: (request.body as { name: string }).name };
      serverItems = [...serverItems, created];
      return { status: 201, data: created };
    });
    const { user } = await renderList();

    await user.type(addInput(), 'Eggs');
    await user.click(addButton());

    await screen.findByText('Eggs');
    expect(writes()).toEqual([{ method: 'POST', path: ITEMS_URL, body: { name: 'Eggs' } }]);
    expect(fakeBackend.calls('PUT', LIST_URL)).toHaveLength(0);
    await waitFor(() => expect(addInput().value).toBe(''));
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Apples', 'Eggs']);
  });

  it('Edit then Save sends exactly one PATCH of that item', async () => {
    fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, (request) => {
      const name = (request.body as { name: string }).name;
      serverItems = serverItems.map((i) => (i.id === BREAD.id ? { ...i, name } : i));
      return { status: 200, data: { ...BREAD, name } };
    });
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.type(renameInput(), 'Brown bread');
    await user.click(saveButton());

    await screen.findByText('Brown bread');
    expect(writes()).toEqual([{ method: 'PATCH', path: `${ITEMS_URL}/${BREAD.id}`, body: { name: 'Brown bread' } }]);
    expect(fakeBackend.calls('PUT', LIST_URL)).toHaveLength(0);
  });

  it('Delete sends exactly one DELETE of that item', async () => {
    fakeBackend.on('DELETE', `${ITEMS_URL}/${MILK.id}`, () => {
      serverItems = serverItems.filter((i) => i.id !== MILK.id);
      return { status: 204 };
    });
    const { user } = await renderList();

    await user.click(deleteButton(0));

    await waitFor(() => expect(screen.queryByText('Milk')).not.toBeInTheDocument());
    expect(writes()).toEqual([{ method: 'DELETE', path: `${ITEMS_URL}/${MILK.id}`, body: undefined }]);
    expect(fakeBackend.calls('PUT', LIST_URL)).toHaveLength(0);
  });

  // -----------------------------------------------------------------
  // refused on the screen: blank
  // -----------------------------------------------------------------

  it('refuses a blank add without a request', async () => {
    const { user } = await renderList();

    await user.click(addButton());
    expect(alerts().map((a) => a.textContent)).toEqual([NEEDS_A_NAME]);

    await user.type(addInput(), '   ');
    await user.click(addButton());
    expect(alerts().map((a) => a.textContent)).toEqual([NEEDS_A_NAME]);
    expect(writes()).toEqual([]);
  });

  it('refuses a blank rename without a request and keeps the editor open', async () => {
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.click(saveButton());

    expect(alerts().map((a) => a.textContent)).toEqual([NEEDS_A_NAME]);
    expect(writes()).toEqual([]);
    expect(saveButton()).toBeInTheDocument();
    expect(renameInput().value).toBe('');
  });

  // -----------------------------------------------------------------
  // refused on the screen: length in characters, nothing cut
  // -----------------------------------------------------------------

  it('has no maxLength on the add input or the rename editor', async () => {
    const { user } = await renderList();

    expect(addInput()).not.toHaveAttribute('maxlength');
    await user.click(editButton(0));
    expect(renameInput()).not.toHaveAttribute('maxlength');
  });

  it('refuses a typed 256-character add without a request and keeps all 256 characters', { timeout: 30000 }, async () => {
    const name = FOUR_BYTES.repeat(256);
    const { user } = await renderList();

    await user.type(addInput(), name);
    expect(addInput().value).toBe(name);
    await user.click(addButton());

    expect(alerts().map((a) => a.textContent)).toEqual([TOO_LONG]);
    expect(writes()).toEqual([]);
    expect(addInput().value).toBe(name);
    expect([...addInput().value]).toHaveLength(256);
  });

  it('refuses a pasted 256-character add without a request and keeps all 256 characters', async () => {
    const name = FOUR_BYTES.repeat(256);
    const { user } = await renderList();

    await user.click(addInput());
    await user.paste(name);
    expect(addInput().value).toBe(name);
    await user.click(addButton());

    expect(alerts().map((a) => a.textContent)).toEqual([TOO_LONG]);
    expect(writes()).toEqual([]);
    expect(addInput().value).toBe(name);
  });

  it('refuses a typed and a pasted 256-character rename without a request and keeps all 256 characters', { timeout: 30000 }, async () => {
    const name = FOUR_BYTES.repeat(256);
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.type(renameInput(), name);
    expect(renameInput().value).toBe(name);
    await user.click(saveButton());

    expect(alerts().map((a) => a.textContent)).toEqual([TOO_LONG]);
    expect(writes()).toEqual([]);
    expect(renameInput().value).toBe(name);

    await user.clear(renameInput());
    await user.click(renameInput());
    await user.paste(name);
    expect(renameInput().value).toBe(name);
    await user.click(saveButton());

    expect(alerts().map((a) => a.textContent)).toEqual([TOO_LONG]);
    expect(writes()).toEqual([]);
    expect(renameInput().value).toBe(name);
  });

  it('sends a 255-character add whole', async () => {
    const name = FOUR_BYTES.repeat(255);
    fakeBackend.on('POST', ITEMS_URL, { status: 201, data: { id: 'd0000000-0000-4000-8000-000000000004', name } });
    const { user } = await renderList();

    await user.click(addInput());
    await user.paste(name);
    await user.click(addButton());

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()).toEqual([{ method: 'POST', path: ITEMS_URL, body: { name } }]);
    expect(alerts()).toEqual([]);
  });

  it('sends a 255-character rename whole', async () => {
    const name = FOUR_BYTES.repeat(255);
    fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, { status: 200, data: { ...BREAD, name } });
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.paste(name);
    await user.click(saveButton());

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()).toEqual([{ method: 'PATCH', path: `${ITEMS_URL}/${BREAD.id}`, body: { name } }]);
  });

  // -----------------------------------------------------------------
  // where the screen's own refusal appears and when it clears
  // -----------------------------------------------------------------

  it('shows the add refusal with the add input and clears it when the input changes', async () => {
    const { user } = await renderList();

    await user.click(addButton());
    const form = addInput().closest('form') as HTMLElement;
    expect(form).not.toBeNull();
    expect(within(form).getByRole('alert')).toHaveTextContent(NEEDS_A_NAME);
    expect(alerts()).toHaveLength(1);

    await user.type(addInput(), 'E');
    expect(alerts()).toEqual([]);
  });

  it('shows the rename refusal with the open editor and clears it when the input changes', async () => {
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.click(saveButton());

    const editor = renameInput().closest('form') as HTMLElement;
    expect(editor).not.toBeNull();
    expect(editor).not.toBe(addInput().closest('form'));
    expect(within(editor).getByRole('alert')).toHaveTextContent(NEEDS_A_NAME);
    expect(alerts()).toHaveLength(1);

    await user.type(renameInput(), 'B');
    expect(alerts()).toEqual([]);
  });

  it('clears the rename refusal when the editor is cancelled', async () => {
    const { user } = await renderList();

    await user.click(editButton(1));
    await user.clear(renameInput());
    await user.click(saveButton());
    expect(alerts()).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(alerts()).toEqual([]);
  });

  it('clears the add refusal after a change is sent successfully', async () => {
    fakeBackend.on('DELETE', `${ITEMS_URL}/${APPLES.id}`, () => {
      serverItems = serverItems.filter((i) => i.id !== APPLES.id);
      return { status: 204 };
    });
    const { user } = await renderList();

    await user.click(addButton());
    expect(alerts()).toHaveLength(1);

    await user.click(deleteButton(2));
    await waitFor(() => expect(screen.queryByText('Apples')).not.toBeInTheDocument());
    expect(alerts()).toEqual([]);
  });

  // -----------------------------------------------------------------
  // failures: which change, why, and the saved state shown again
  // -----------------------------------------------------------------

  type Change = 'add' | 'rename' | 'remove';

  const BASE: Record<Change, string> = {
    add: 'The item was not added.',
    rename: 'The item was not renamed.',
    remove: 'The item was not removed.',
  };

  /** Script `reply` for the change, and make the server's list differ afterwards so the refetch is visible. */
  function failWith(change: Change, reply: FakeReply): void {
    const answer = () => {
      serverItems = [...serverItems, { id: 'e0000000-0000-4000-8000-000000000005', name: 'Saved elsewhere' }];
      return reply;
    };
    if (change === 'add') fakeBackend.on('POST', ITEMS_URL, answer);
    if (change === 'rename') fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, answer);
    if (change === 'remove') fakeBackend.on('DELETE', `${ITEMS_URL}/${MILK.id}`, answer);
  }

  async function attempt(user: ReturnType<typeof userEvent.setup>, change: Change): Promise<void> {
    if (change === 'add') {
      await user.type(addInput(), 'Eggs');
      await user.click(addButton());
    }
    if (change === 'rename') {
      await user.click(editButton(1));
      await user.clear(renameInput());
      await user.type(renameInput(), 'Brown bread');
      await user.click(saveButton());
    }
    if (change === 'remove') {
      await user.click(deleteButton(0));
    }
  }

  const failures: Array<[string, Change, FakeReply, string]> = [
    [
      'a 400 with errors.name[0]',
      'add',
      { status: 400, data: { errors: { name: ['A name must be plain text.'] } } },
      'The item was not added. A name must be plain text.',
    ],
    [
      'a 404 with a message',
      'rename',
      { status: 404, data: { message: 'No item with this id in this list.' } },
      'The item was not renamed. No item with this id in this list.',
    ],
    ['a connection failure', 'remove', connectionFailure(), 'The item was not removed. The connection failed.'],
    ['a timeout', 'add', timeout(), 'The item was not added. The connection failed.'],
    ['a PARSING_ERROR with originalStatus 502 and no body', 'add', parsingError(502), 'The item was not added.'],
    ['a CUSTOM_ERROR', 'rename', { error: { status: 'CUSTOM_ERROR', error: 'something' } }, 'The item was not renamed.'],
    ['a 500 with no body', 'remove', { status: 500 }, 'The item was not removed.'],
    [
      'a 400 with errors on the first field and a message',
      'rename',
      { status: 400, data: { message: 'ignored', errors: { body: ['The request body must be a JSON object.'], name: ['x'] } } },
      'The item was not renamed. The request body must be a JSON object.',
    ],
  ];

  for (const [label, change, reply, expected] of failures) {
    it(`${change}: ${label} shows "${expected}" and the list as saved`, async () => {
      failWith(change, reply);
      const { user } = await renderList();
      const getsBefore = getCount();

      await attempt(user, change);

      await screen.findByText('Saved elsewhere');
      expect(getCount()).toBeGreaterThan(getsBefore);
      await waitFor(() => expect(alerts()).toHaveLength(1));
      expect(alerts()[0].textContent).toBe(expected);
      expect(BASE[change]).toBe(expected.slice(0, BASE[change].length));
      expect(writes()).toHaveLength(1);
      expect(fakeBackend.calls('PUT', LIST_URL)).toHaveLength(0);
    });
  }

  it('closes the rename editor after a failed rename', async () => {
    failWith('rename', { status: 404, data: { message: 'No item with this id in this list.' } });
    const { user } = await renderList();

    await attempt(user, 'rename');

    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('Brown bread')).not.toBeInTheDocument();
    expect(screen.getByText('Bread')).toBeInTheDocument();
  });

  it('when the connection is down, the refetch fails too: still says the change was not saved and keeps showing the saved list', async () => {
    const { user } = await renderList();
    // From now on every request fails without an answer, the list's refetch included.
    fakeBackend.on('DELETE', `${ITEMS_URL}/${MILK.id}`, connectionFailure());
    fakeBackend.on('GET', LIST_URL, connectionFailure());
    const getsBefore = getCount();

    await attempt(user, 'remove');

    await waitFor(() => expect(getCount()).toBeGreaterThan(getsBefore));
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(alerts()[0].textContent).toBe('The item was not removed. The connection failed.');
    expect(shownNames()).toEqual(['Milk', 'Bread', 'Apples']);
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(3);
  });

  it('when the list was removed elsewhere, says the change was not saved and no longer shows the removed list', async () => {
    const { user } = await renderList();
    const gone = { status: 404, data: { message: 'No list with this id.' } };
    fakeBackend.on('PATCH', `${ITEMS_URL}/${BREAD.id}`, gone);
    fakeBackend.on('GET', LIST_URL, gone);
    const getsBefore = getCount();

    await attempt(user, 'rename');

    await waitFor(() => expect(getCount()).toBeGreaterThan(getsBefore));
    await waitFor(() => expect(screen.queryByText('Milk')).not.toBeInTheDocument());
    expect(alerts().map((a) => a.textContent)).toEqual(['The item was not renamed. No list with this id.']);
    expect(screen.queryAllByRole('button', { name: 'Delete' })).toHaveLength(0);
  });

  it('clears the failure alert after the next successful change', async () => {
    failWith('remove', connectionFailure());
    fakeBackend.on('POST', ITEMS_URL, (request) => {
      const created = { id: 'd0000000-0000-4000-8000-000000000004', name: (request.body as { name: string }).name };
      serverItems = [...serverItems, created];
      return { status: 201, data: created };
    });
    const { user } = await renderList();

    await attempt(user, 'remove');
    await waitFor(() => expect(alerts()).toHaveLength(1));

    await user.type(addInput(), 'Eggs');
    await user.click(addButton());

    await screen.findByText('Eggs');
    await waitFor(() => expect(alerts()).toEqual([]));
  });
});
