import { splitAtNames } from "@agenteschat/client/lib/text";
import { type AgentAppearance, codeAndBold, Icon, type IconName } from "@agenteschat/ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { AgentWho, PersonWho } from "@/components/AgentAvatar";

/**
 * Minimal toasts in the design language (glass, overlay shadow, icon + words, the tone's soft glow from the right).
 * Failed writes show the server's message; confirmations are rare and short.
 */
export interface Toast {
  id: number;
  tone: "success" | "info" | "warning" | "error" | "neutral";
  text: string;
  /** A second, smaller line ("Salvo" → "Autonomia: Pergunta sempre"). */
  detail?: string;
  /** Quick actions ("Ajustar", "Desfazer"); usually one. */
  actions?: ToastAction[];
  /** The agent the words name: its face goes before its name. */
  who?: ToastWho;
  /** In place of the tone's icon. */
  icon?: IconName;
  /** Its time is up: it plays its exit (`.ac-toast[data-leaving]`, `--dur-fast`) before it goes. */
  leaving?: boolean;
}

/**
 * Who a toast names, an agent (its look) or a person (`person`, with their photo when they have one). Toasts draw outside
 * the workspace (no directory there), so the caller hands the face.
 */
export interface ToastWho {
  name: string;
  appearance?: AgentAppearance;
  person?: { image?: string | null };
}

/** Words for a toast: plain, or naming someone (`who`), drawn with their face before their name. */
export type ToastText = string | { text: string; who: ToastWho };

export interface ToastAction {
  label: string;
  run: () => void;
  /** The only way back for this one thing: the same words said of another don't take its toast away. */
  keeps?: true;
}

interface ToastApi {
  show: (
    text: ToastText,
    tone?: Toast["tone"],
    action?: ToastAction | ToastAction[],
    detail?: string,
    icon?: IconName,
  ) => void;
}

const ToastContext = createContext<ToastApi>({ show: () => {} });

/**
 * How long a toast stays; a word said in a toast's place (`useSaid`) stays as long, and so does an action that waits
 * for its Desfazer (cancelling an invitation).
 */
export const TOAST_MS = 6000;

let nextId = 1;
/** A toast's exit (`--dur-fast`). */
const LEAVE_MS = 140;
/** The check is for what was done; a neutral toast only tells. */
const TONE_ICON: Record<Toast["tone"], IconName> = {
  success: "check",
  info: "check",
  warning: "alert",
  error: "alert",
  neutral: "info",
};

/** A tiny store so non-React code (the QueryClient) can raise toasts. */
export function createToastStore() {
  let toasts: Toast[] = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  return {
    show(
      words: ToastText,
      tone: Toast["tone"] = "success",
      action?: ToastAction | ToastAction[],
      detail?: string,
      icon?: IconName,
    ) {
      const actions = action ? (Array.isArray(action) ? action : [action]) : [];
      const text = typeof words === "string" ? words : words.text;
      const toast = {
        id: nextId++,
        tone,
        text,
        ...(typeof words === "string" ? {} : { who: words.who }),
        ...(detail ? { detail } : {}),
        ...(icon ? { icon } : {}),
        ...(actions.length > 0 ? { actions } : {}),
      };
      // The same words replace the older one ("Salvo" after "Salvo": the newest detail and Desfazer).
      toasts = [...toasts.filter((t) => t.text !== text || t.actions?.some((a) => a.keeps)), toast].slice(-3);
      emit();
      setTimeout(() => {
        toasts = toasts.map((t) => (t.id === toast.id ? { ...t, leaving: true } : t));
        emit();
        setTimeout(() => {
          toasts = toasts.filter((t) => t.id !== toast.id);
          emit();
        }, LEAVE_MS);
      }, TOAST_MS);
    },
    dismiss(id: number) {
      toasts = toasts.filter((t) => t.id !== id);
      emit();
    },
    get: () => toasts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type ToastStore = ReturnType<typeof createToastStore>;

export function ToastProvider({
  store,
  closeLabel,
  children,
}: {
  store: ToastStore;
  closeLabel: string;
  children: ReactNode;
}) {
  const toasts = useSyncExternalStore(store.subscribe, store.get, store.get);
  const show = useCallback(
    (text: ToastText, tone?: Toast["tone"], action?: ToastAction | ToastAction[], detail?: string, icon?: IconName) =>
      store.show(text, tone, action, detail, icon),
    [store],
  );
  // Stable: a toast appearing must not re-render everything that can show one.
  const value = useMemo(() => ({ show }), [show]);
  const stack = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: other toasts are other boxes to lift
  useLayoutEffect(() => {
    const el = stack.current;
    if (!el) return;
    const shown = [...el.children] as HTMLElement[];
    const lift = () => {
      const lifts = toastLifts(shown.map((t) => t.offsetHeight));
      for (const [i, t] of shown.entries()) {
        t.style.setProperty("--toast-y", `${lifts[i]?.y ?? 0}px`);
        t.style.setProperty("--toast-n", String(lifts[i]?.n ?? 0));
      }
    };
    lift();
    // A toast whose words wrap anew (a phone turned) lifts the older ones with it.
    const ro = new ResizeObserver(lift);
    for (const t of shown) ro.observe(t);
    return () => ro.disconnect();
  }, [toasts]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* In <body>, beside any side panel (also there): everything else goes inert under one, and a Desfazer must not. */}
      {createPortal(
        <div ref={stack} className="ac-toasts" aria-live="polite">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`ac-toast ac-toast--${toast.tone}`}
              role={toast.tone === "error" ? "alert" : "status"}
              data-leaving={toast.leaving || undefined}
            >
              <Icon name={toast.icon ?? TONE_ICON[toast.tone]} />
              {/* Actions that don't fit beside the words go under them, the × stays beside the first line. */}
              <span className="ac-actline">
                <span className="ac-toast__text">
                  {toast.detail ? (
                    <>
                      <b className="ac-toast__title">
                        <ToastWords toast={toast} />
                      </b>
                      <small className="ac-toast__detail">{codeAndBold(toast.detail)}</small>
                    </>
                  ) : (
                    <ToastWords toast={toast} />
                  )}
                </span>
                {toast.actions?.length ? (
                  <span className="ac-toast__acts ac-acts">
                    {toast.actions.map((action) => (
                      <button
                        key={action.label}
                        type="button"
                        className="ac-btn ac-btn--ghost ac-btn--sm"
                        onClick={() => {
                          action.run();
                          store.dismiss(toast.id);
                        }}
                      >
                        {action.label}
                      </button>
                    ))}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="ac-btn ac-btn--ghost ac-btn--sm ac-btn--icon ac-toast__close"
                aria-label={closeLabel}
                onClick={() => store.dismiss(toast.id)}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

/**
 * Each toast's lift off the stack's foot (`.ac-toasts`), oldest first: the heights of the toasts newer than it, which
 * stand under it, and how many they are (a gap each).
 */
export const toastLifts = (heights: readonly number[]) =>
  heights.map((_, i) => ({ y: heights.slice(i + 1).reduce((sum, h) => sum + h, 0), n: heights.length - 1 - i }));

/**
 * A toast's words, a command or a setting in them as code; the agent or person it names with their face before the name
 * (`.ac-who`), as in the conversation.
 */
function ToastWords({ toast }: { toast: Toast }) {
  const who = toast.who;
  if (!who) return <>{codeAndBold(toast.text)}</>;
  return (
    <>
      {splitAtNames(toast.text, [who.name]).map((part, i) =>
        typeof part === "string" ? (
          codeAndBold(part, `w${i}`)
        ) : who.person ? (
          <PersonWho key="who" name={who.name} image={who.person.image} />
        ) : (
          <AgentWho key="who" name={who.name} appearance={who.appearance} />
        ),
      )}
    </>
  );
}

/**
 * A word said in a toast's place, for as long as a toast would stay: a window that fills the page says it in a line
 * of its own, where a toast would land on its corner. `at` makes the same words said again new.
 */
export function useSaid<T extends string = string>() {
  const [said, setSaid] = useState<{ text: T; error: boolean; at: number } | null>(null);
  useEffect(() => {
    if (!said) return;
    const id = setTimeout(() => setSaid(null), TOAST_MS);
    return () => clearTimeout(id);
  }, [said]);
  const say = useCallback((text: T, error = false) => setSaid({ text, error, at: Date.now() }), []);
  const unsay = useCallback(() => setSaid(null), []);
  return { said, say, unsay };
}
