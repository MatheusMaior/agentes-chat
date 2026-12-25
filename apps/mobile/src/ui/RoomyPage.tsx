import { createContext, type ReactNode, useContext } from "react";
import { LIST_ROW, ROOMY_ROW } from "./list-row";
import { TextCap } from "./text-scale";
import { CONTENT_MAX_SCALE } from "./type-scale";

const Roomy = createContext(false);

/**
 * A page on a conversation's own measures (`ROOMY_ROW`): its lists' rows, their headers, the filters over them and what
 * stands in for them while they load take its wider sides and its larger faces, with nobody saying so to each. Its
 * words grow as far as a conversation's.
 */
export function RoomyPage({ children }: { children: ReactNode }) {
  return (
    <Roomy.Provider value={true}>
      <TextCap max={CONTENT_MAX_SCALE}>{children}</TextCap>
    </Roomy.Provider>
  );
}

/** The measures of a list here: what its caller asks for, else its page's. */
export function useRowSize(roomy?: boolean) {
  const page = useContext(Roomy);
  return (roomy ?? page) ? ROOMY_ROW : LIST_ROW;
}
