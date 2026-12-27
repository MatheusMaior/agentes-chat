import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { RequestCard } from "../src/components/RequestCard";
import { createRequestDock, RequestDockHost, RequestDockProvider } from "../src/components/RequestDock";

afterEach(() => cleanup());

/** Three stubs in the conversation's order, as their messages would lay them out. */
function stubs(...ids: string[]) {
  const list = document.createElement("div");
  const out = new Map<string, HTMLElement>();
  for (const id of ids) {
    const el = document.createElement("button");
    list.append(el);
    out.set(id, el);
  }
  return out;
}

describe("the request dock's store", () => {
  test("orders by the stubs' place, the oldest in front, and a new request unfolds it", () => {
    const dock = createRequestDock();
    const at = stubs("a", "b", "c");
    for (const id of ["c", "a", "b"]) {
      dock.put(id);
      dock.setStub(id, at.get(id) ?? null);
    }
    expect(dock.get().entries.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(dock.get().front).toBe("a");
    dock.fold(true);
    expect(dock.get().folded).toBe(true);
    dock.put("d");
    expect(dock.get().folded).toBe(false);
  });

  test("steps round, a stub brings its card forward open and lit, a decided front card gives way to the next", () => {
    const dock = createRequestDock();
    const at = stubs("a", "b", "c");
    for (const id of ["a", "b", "c"]) {
      dock.put(id);
      dock.setStub(id, at.get(id) ?? null);
    }
    dock.step(-1);
    expect(dock.get()).toMatchObject({ front: "c" });
    dock.step(1);
    expect(dock.get()).toMatchObject({ front: "a" });
    dock.fold(true);
    dock.show("b");
    expect(dock.get()).toMatchObject({ front: "b", folded: false, flash: 1 });
    // Decided in front: the one after it comes forward.
    dock.drop("b");
    expect(dock.get().front).toBe("c");
    // The last one decided: the one before it.
    dock.drop("c");
    expect(dock.get().front).toBe("a");
    dock.drop("a");
    expect(dock.get()).toMatchObject({ entries: [], front: null, folded: false });
  });
});

let conversationDock = createRequestDock();

function Conversation({ answered = false }: { answered?: boolean }) {
  const dock = conversationDock;
  return (
    <RequestDockProvider value={dock}>
      <div className="rows">
        <RequestCard
          id="r1"
          kind="approval"
          agent={undefined}
          label="Pedido de aprovação"
          mine
          lead="Posso publicar o site?"
          actions={<button type="button">Aprovar</button>}
          what="Publicar o site"
          answer={answered ? { done: true, text: "Você aprovou" } : undefined}
        />
      </div>
      <div className="composer">
        <RequestDockHost dock={dock} />
      </div>
    </RequestDockProvider>
  );
}

describe("a waiting card in a conversation", () => {
  test("docks over the composer and leaves a stub in its message; decided, it is back in its message as the record", () => {
    conversationDock = createRequestDock();
    const { container, rerender } = render(<Conversation />);
    const rows = container.querySelector(".rows") as HTMLElement;
    const host = container.querySelector(".rq-dock") as HTMLElement;
    expect(rows.querySelector(".rq-stub")).not.toBeNull();
    expect(rows.querySelector(".rq")).toBeNull();
    const card = host.querySelector(".rq.rq--docked") as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Posso publicar o site?");
    expect(host.hidden).toBe(false);
    // Its stub brings it forward, lit up.
    act(() => fireEvent.click(rows.querySelector(".rq-stub") as HTMLElement));
    expect(conversationDock.get().flash).toBe(1);
    rerender(<Conversation answered />);
    expect(rows.querySelector(".rq-stub")).toBeNull();
    expect(rows.querySelector(".rq")?.textContent).toContain("Você aprovou");
    expect(host.querySelector(".rq")).toBeNull();
    expect(host.hidden).toBe(true);
  });

  test("its stub says the agent's words without their marks, a title of its own as it is", () => {
    const dock = createRequestDock();
    const { container } = render(
      <RequestDockProvider value={dock}>
        <RequestCard
          id="q1"
          kind="question"
          agent={undefined}
          label="Pergunta"
          mine
          lead="Seu cartão acumula **pontos ou cashback**?"
          what="Seu cartão acumula **pontos ou cashback**?"
        />
        <RequestCard
          id="q2"
          kind="secret"
          agent={undefined}
          label="Segredo"
          mine
          heading={{ title: "__TOKEN__" }}
          what="__TOKEN__"
        />
      </RequestDockProvider>,
    );
    const said = [...container.querySelectorAll(".rq-stub__what")].map((el) => el.textContent);
    expect(said).toEqual(["Seu cartão acumula pontos ou cashback?", "__TOKEN__"]);
  });

  test("outside a conversation (a panel, the inbox) it never docks", () => {
    const { container } = render(
      <RequestCard
        id="r2"
        kind="approval"
        agent={undefined}
        label="Pedido de aprovação"
        mine
        actions={<button type="button">Aprovar</button>}
        what="Publicar o site"
      />,
    );
    expect(container.querySelector(".rq-stub")).toBeNull();
    expect(container.querySelector(".rq--docked")).toBeNull();
  });
});
