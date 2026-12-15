/**
 * Polling for information drawn on screen. Keep the first read with the caller (the app layer prepares its
 * contents while hidden), stop the timer altogether out of sight and catch up once on return.
 */
export function visibleInterval(read: () => void, ms: number) {
  let timer = document.hidden ? undefined : setInterval(read, ms);
  const change = () => {
    if (document.hidden) {
      clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = setInterval(read, ms);
      read();
    }
  };
  document.addEventListener("visibilitychange", change);
  return () => {
    document.removeEventListener("visibilitychange", change);
    clearInterval(timer);
  };
}
