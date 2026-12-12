import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';

/**
 * <List /> through its manifest route (/clarion-app/lists/:id): the host
 * renders a route element with no props, so the screen must read the list id
 * from the route and still fetch and show that list.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend } from './testing/fakeBackend';
import { renderAtRoute } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');

const PATH = '/clarion-app/lists/:id';
const LIST_ID = '3f2b6c1e-8d4a-4b7e-9c21-5a6d7e8f9012';

describe('List via its declared route', () => {
  beforeEach(() => fakeBackend.reset());

  it('is exported from index.ts as a component taking no props', () => {
    const component = exportsOfIndex['List'];
    expect(typeof component, 'List is not exported from index.ts').toBe('function');
    expect((component as (...args: unknown[]) => unknown).length).toBe(0);
  });

  it('fetches the list named by the route and shows its items when mounted with no props', async () => {
    fakeBackend.on('GET', `/lists/${LIST_ID}`, {
      status: 200,
      data: {
        id: LIST_ID,
        name: 'Groceries',
        items: [
          { id: 'a1b2c3d4-0000-4000-8000-000000000001', name: 'Milk' },
          { id: 'a1b2c3d4-0000-4000-8000-000000000002', name: 'Eggs' },
        ],
      },
    });
    const List = exportsOfIndex['List'] as React.ComponentType;
    renderAtRoute(<List />, PATH, `/clarion-app/lists/${LIST_ID}`);

    expect(await screen.findByText('Milk')).toBeInTheDocument();
    expect(screen.getByText('Eggs')).toBeInTheDocument();
    expect(screen.getByText(/Groceries/)).toBeInTheDocument();
    expect(fakeBackend.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /lists/${LIST_ID}`]);
  });
});
