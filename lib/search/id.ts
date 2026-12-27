import type { SearchResult } from '@app/lib/search/client.ts';

interface PageRequest {
  keyword: string;
  limit: number;
  offset: number;
}

export async function searchWithExactID<T extends PageRequest>(
  request: T,
  search: (request: T) => Promise<SearchResult>,
  fetchByID: (id: number) => Promise<{ id: number } | undefined>,
): Promise<SearchResult> {
  const { keyword, offset, limit } = request;
  const id = Number(keyword);
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== keyword) {
    return search(request);
  }
  if (!(await fetchByID(id))) {
    return search(request);
  }

  // The pinned ID occupies one slot independently of any ordinary hits.
  const page = await search({
    ...request,
    offset: Math.max(0, offset - 1),
    limit: offset === 0 ? limit - 1 : limit,
  });
  return {
    ids: offset === 0 ? [id, ...page.ids] : page.ids,
    total: page.total + 1,
  };
}
