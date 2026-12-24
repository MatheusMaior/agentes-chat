import { kitCss } from "@agenteschat/ui/testing";

/** The kit and the app's base sheets in the order `src/styles.css` layers them, then the page sheets named (under `src/`), which win over them. */
export const appCss = async (...sheets: string[]) => {
  const app = ["layout.css", "responsive.css", "chat/looks.css", ...sheets];
  const read = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url).pathname).text();
  return [await kitCss(), ...(await Promise.all(app.map(read)))].join("\n");
};
