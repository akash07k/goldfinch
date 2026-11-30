import { useCallback, useLayoutEffect, useRef, useState } from "react";

export function useLatestRead() {
  const [reading, setReading] = useState(false);
  const current = useRef<symbol>(undefined);

  useLayoutEffect(() => () => void (current.current = undefined), []);

  const isReading = useCallback(() => current.current !== undefined, []);
  const invalidate = useCallback(() => {
    current.current = undefined;
    setReading(false);
  }, []);
  const start = useCallback(() => {
    const token = Symbol();
    current.current = token;
    setReading(true);
    return {
      active: () => current.current === token,
      finish: () => {
        if (current.current === token) {
          current.current = undefined;
          setReading(false);
        }
      },
    };
  }, []);
  return { reading, isReading, start, invalidate };
}
