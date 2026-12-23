import { useEffect, useState } from "react";

/** True once `key` has stayed the same for `ms`. With null nothing is counted; another key, or the
 *  same one after a null, counts from the start. */
export function useLasted(key: string | null, ms: number): boolean {
  const [lasted, setLasted] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setLasted(key), ms);
    return () => {
      clearTimeout(timer);
      setLasted(null);
    };
  }, [key, ms]);
  return key !== null && lasted === key;
}
