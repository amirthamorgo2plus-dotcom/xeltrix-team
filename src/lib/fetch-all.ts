// PostgREST caps a response at 1000 rows, so paginate anything that can exceed it.
export async function fetchAll<T>(
  // Supabase query builders are thenable rather than real Promises.
  run: (from: number, to: number) => PromiseLike<{ data: T[] | null }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await run(from, from + 999);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
