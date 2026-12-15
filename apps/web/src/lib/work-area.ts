/**
 * The work area beside the sidebar (`.shell__work`): what floats over a page's foot hangs from it, since the page
 * itself is a containing block (layout.css `.shell__main`) where neither `sticky` nor `fixed` reaches the bottom of a
 * short list.
 */
export const workArea = () => document.querySelector(".shell__work");

/**
 * The docked column, its exit copy and the Code page change the sheet around them. Only watch the
 * sheet's immediate children and Activity's visibility on these surfaces. A :has() on the sheet
 * can make the engine reconsider the entire conversation on every new message.
 */
export function watchSheets(pages: HTMLDivElement | null) {
  if (!pages) return;
  const watch = new MutationObserver(sync);
  function sync() {
    if (!pages) return;
    watch.disconnect();
    watch.observe(pages, { childList: true });
    let column = false;
    let code = false;
    for (const child of pages.children) {
      if (!(child instanceof HTMLElement)) continue;
      const side = child.classList.contains("members-side");
      if (!side && !child.classList.contains("code-page")) continue;
      watch.observe(child, { attributes: true, attributeFilter: ["style"] });
      if (child.style.display === "none") continue;
      if (side) column = true;
      else code = true;
    }
    pages.toggleAttribute("data-side-column", column);
    pages.toggleAttribute("data-code-page", code);
  }
  sync();
  return () => watch.disconnect();
}

/**
 * Each split ends its page. Pass the work area's height down just that chain (over-pages.css).
 * A descendant :has(.page-split) would check every wrapper in every page, including message lists.
 */
export function fitSplit(split: HTMLDivElement | null) {
  const main = split?.closest(".shell__main");
  if (!split || !main) return;
  const chain: HTMLElement[] = [];
  for (let node = split.parentElement; node; node = node.parentElement) {
    node.dataset.hasSplit = "";
    chain.push(node);
    if (node === main) break;
  }
  return () => {
    for (const node of chain) delete node.dataset.hasSplit;
  };
}
