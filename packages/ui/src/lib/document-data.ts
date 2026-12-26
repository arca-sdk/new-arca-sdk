/**
 * Give optional data a short head start while rendering a document. The
 * live screen has its own retry path. A late answer must never overwrite
 * fresher data, so only the caller that wins this race publishes a result.
 */
export async function documentData<T>(read: () => Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 350);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
