import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';

/**
 * <Lists /> through its manifest route (/clarion-app/lists): the host renders
 * a route element with no props, so the screen must take none and still
 * fetch and show the lists.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { fakeBackend } from './testing/fakeBackend';
import { renderAtRoute } from './testing/renderWithStore';

const exportsOfIndex: Record<string, unknown> = await import('./index');

const PATH = '/clarion-app/lists';

describe('Lists via its declared route', () => {
  beforeEach(() => fakeBackend.reset());

  it('is exported from index.ts as a component taking no props', () => {
    const component = exportsOfIndex['Lists'];
    expect(typeof component, 'Lists is not exported from index.ts').toBe('function');
    expect((component as (...args: unknown[]) => unknown).length).toBe(0);
  });

  it('fetches the lists and shows them when mounted with no props', async () => {
    fakeBackend.on('GET', '/lists', {
      status: 200,
      data: [
        { id: '11111111-1111-4111-8111-111111111111', name: 'Groceries', items: [] },
        { id: '22222222-2222-4222-8222-222222222222', name: 'Hardware', items: [] },
      ],
    });
    const Lists = exportsOfIndex['Lists'] as React.ComponentType;
    renderAtRoute(<Lists />, PATH);

    expect(await screen.findByText('Groceries')).toBeInTheDocument();
    expect(screen.getByText('Hardware')).toBeInTheDocument();
    expect(fakeBackend.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /lists']);
  });
});
