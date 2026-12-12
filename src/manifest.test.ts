import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Manifest verification. package.json is read as data (it is the manifest the
 * host consumes). index.ts is imported and its real exports are inspected, so
 * a component that is not exported, or a slice exported under another
 * binding, is caught by behaviour rather than by spelling.
 *
 * The host builds its store from customFields.clarion.api and its routes from
 * customFields.clarion.routes; a route element receives no props.
 */

vi.mock('./config', async () => (await import('./testing/fakeBackend')).configMock());
vi.mock('@clarion-app/frontend-base', async () => (await import('./testing/fakeBackend')).frontendBaseMock());

import { baseQueryOptions } from './testing/fakeBackend';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf-8'));

const clarion = pkg.customFields?.clarion ?? {};
const routes: Array<{ path: string; element: string }> = clarion.routes ?? [];
const menu: { name?: string; entries?: Array<{ name: string; path: string }> } = clarion.menu ?? {};
const apiList: string[] = clarion.api ?? [];

const exportsOfIndex: Record<string, unknown> = await import('./index');

const EXPECTED_ROUTES = [
  { path: '/clarion-app/lists', element: 'Lists' },
  { path: '/clarion-app/lists/:id', element: 'List' },
];

function componentNameFromElement(element: string): string {
  const m = element.match(/^<\s*([A-Za-z0-9_]+)\s*\/>$/);
  if (!m) {
    throw new Error(`could not read a component name from route element "${element}"`);
  }
  return m[1];
}

/** An RTK Query slice, recognised by what it is rather than by its name. */
function isApiSlice(value: unknown): value is { reducerPath: string; reducer: unknown; middleware: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { reducerPath?: unknown }).reducerPath === 'string' &&
    typeof (value as { reducer?: unknown }).reducer === 'function' &&
    typeof (value as { middleware?: unknown }).middleware === 'function'
  );
}

describe('manifest — routes', () => {
  it('declares exactly the two routes, each with its element', () => {
    expect(routes.map((r) => ({ path: r.path, element: componentNameFromElement(r.element) }))).toEqual(EXPECTED_ROUTES);
  });

  it.each(EXPECTED_ROUTES)('$element is exported from index.ts as a component taking no props', ({ element }) => {
    const component = exportsOfIndex[element];
    expect(typeof component, `${element} is not exported from index.ts`).toBe('function');
    expect((component as (...args: unknown[]) => unknown).length).toBe(0);
  });
});

describe('manifest — menu', () => {
  it('is named "List Manager" with the one Lists entry', () => {
    expect(menu.name).toBe('List Manager');
    expect(menu.entries).toEqual([{ name: 'Lists', path: '/clarion-app/lists' }]);
  });

  it('every menu entry points at a declared route', () => {
    const routePaths = new Set(routes.map((r) => r.path));
    expect((menu.entries ?? []).filter((e) => !routePaths.has(e.path))).toEqual([]);
  });
});

describe('manifest — api', () => {
  it('lists exactly listsApi', () => {
    expect(apiList).toEqual(['listsApi']);
  });

  it('every exported RTK Query slice is listed in clarion.api, and nothing listed is missing from the exports', () => {
    const exportedSlices = Object.entries(exportsOfIndex)
      .filter(([, value]) => isApiSlice(value))
      .map(([name]) => name)
      .sort();

    expect(exportedSlices).toEqual([...apiList].sort());
    for (const name of apiList) {
      expect(isApiSlice(exportsOfIndex[name]), `${name} is listed in clarion.api but is not an exported slice`).toBe(true);
    }
  });

  it('the slice uses the reducer path listsApi and the package route prefix', () => {
    const slice = exportsOfIndex.listsApi;
    expect(isApiSlice(slice)).toBe(true);
    expect((slice as { reducerPath: string }).reducerPath).toBe('listsApi');
    expect(baseQueryOptions.some((options) => options.routePrefix === '/api/clarion-app/lists')).toBe(true);
  });
});
