import type { ListProgress, ListType } from './listsApi';

/** The progress line: "No items", or "<done> of <total> done". */
export function progressText({ done, total }: ListProgress): string {
  return total === 0 ? 'No items' : `${done} of ${total} done`;
}

/**
 * A list's progress as the server gave it, else (a server that sends none)
 * counted from its items.
 */
export function listProgress(list: Pick<ListType, 'items' | 'progress'>): ListProgress {
  if (list.progress) return list.progress;
  return {
    done: list.items.filter((item) => item.done === true).length,
    total: list.items.length,
  };
}
