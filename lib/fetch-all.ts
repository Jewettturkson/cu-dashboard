// Supabase returns at most one page of rows per request (1,000 by
// default, and the project can set it lower). A list that must be
// complete, such as the client book a banker searches, has to be
// read page by page. Totals should NOT use this: they are computed
// in the database (see migration 011).

type PageResult<T> = { data: T[] | null; error: { message: string } | null }

const PAGE_SIZE = 1000

/**
 * Read every row of a query. `page` receives an inclusive row range
 * and must return the query for it, with a stable `.order()` (end
 * with a unique column such as id) so pages never overlap or skip.
 * Advances by the number of rows actually returned, so it stays
 * correct whatever page limit the server enforces.
 */
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>
): Promise<{ data: T[]; error: { message: string } | null }> {
  const all: T[] = []
  for (;;) {
    const { data, error } = await page(all.length, all.length + PAGE_SIZE - 1)
    if (error) return { data: all, error }
    if (!data || data.length === 0) break
    all.push(...data)
  }
  return { data: all, error: null }
}
