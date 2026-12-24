/**
 * Everything watched for coming on screen stands `away` px past the edge of the list that scrolls it, as a browser
 * answers there: the list cuts its rows before the window does, so only a margin around the list itself reaches them.
 * `scroll` brings them each of its distances in turn, told in one answer as a browser tells a fast scroll; `undo` puts
 * the DOM's own observer back.
 */
export function pastListEdge(away: number) {
  const native = globalThis.IntersectionObserver;
  const watched = new Set<(...at: number[]) => void>();
  globalThis.IntersectionObserver = class {
    private readonly answers: ((...at: number[]) => void)[] = [];
    constructor(
      private readonly answer: IntersectionObserverCallback,
      private readonly options: IntersectionObserverInit = {},
    ) {}
    observe(target: Element) {
      const { root, rootMargin = "0px" } = this.options;
      const room = root?.contains(target) ? Number.parseInt(rootMargin, 10) : 0;
      const answer = (...at: number[]) =>
        this.answer(
          at.map((px) => ({ isIntersecting: px <= room, target }) as IntersectionObserverEntry),
          this as never,
        );
      this.answers.push(answer);
      watched.add(answer);
      answer(away);
    }
    unobserve() {}
    disconnect() {
      for (const answer of this.answers) watched.delete(answer);
    }
    takeRecords = () => [];
  } as unknown as typeof IntersectionObserver;
  return {
    scroll: (...at: number[]) => {
      for (const answer of [...watched]) answer(...at);
    },
    undo: () => {
      globalThis.IntersectionObserver = native;
    },
  };
}
