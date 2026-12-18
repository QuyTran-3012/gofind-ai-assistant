import { useCallback, useState } from "react";
import type { Run } from "@/lib/client";

/** Keep failures next to the action that owns them, after the epoch check. */
export function useRequest(run: Run) {
  const [error, setError] = useState("");
  const execute: Run = (work, success, options) => {
    setError("");
    return run(work, success, {
      ...options,
      onError(message) {
        setError(message);
        return options?.onError?.(message);
      },
    });
  };
  const clearError = useCallback(() => setError(""), []);
  return { error, execute, clearError };
}
