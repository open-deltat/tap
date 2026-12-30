import { useSyncExternalStore } from "react";

const SECOND = 1_000;
const everySecond = (tell: () => void) => {
  const timer = setInterval(tell, SECOND);
  return () => clearInterval(timer);
};

/** The time, to the second. Null on the server and in the first render: the two clocks never agree. */
export const useNow = (): number | null =>
  useSyncExternalStore(
    everySecond,
    () => Math.floor(Date.now() / SECOND) * SECOND,
    () => null
  );
