import { useCallback, useState } from "react";

export interface AsyncState<TResult> {
  pending: boolean;
  error?: string;
  data?: TResult;
}

/**
 * The smallest useful "run this promise and remember how it went" hook, so the
 * shared components don't pull a query library into the package. Errors are
 * kept as messages: server functions only forward `Error.message` anyway.
 */
export function useAsync<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>,
) {
  const [state, setState] = useState<AsyncState<TResult>>({ pending: false });
  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      setState({ pending: true });
      try {
        const data = await fn(...args);
        setState({ pending: false, data });
        return data;
      } catch (error) {
        setState({
          pending: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    },
    [fn],
  );
  const reset = useCallback(() => setState({ pending: false }), []);
  return { ...state, run, reset };
}
