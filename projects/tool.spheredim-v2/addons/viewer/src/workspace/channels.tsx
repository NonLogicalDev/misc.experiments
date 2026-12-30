import React, {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  useState,
} from "react";

export type ChannelLink = { panelIds?: string[]; channels?: string[] };
type Listener = () => void;
export interface PanelBus {
  get(panel: string, name: string): unknown;
  publish(panel: string, name: string, value: unknown): void;
  subscribe(panel: string, name: string, listener: Listener): () => void;
}
/** Each workspace owns one bus. A publication reaches only explicitly linked panels. */
export function createPanelBus(links: ChannelLink[]): PanelBus {
  const values = new Map<string, unknown>();
  const listeners = new Map<string, Set<Listener>>();
  const key = (panel: string, name: string) => JSON.stringify([panel, name]);
  return {
    get(panel, name) {
      return values.get(key(panel, name));
    },
    publish(panel, name, value) {
      const targets = new Set([panel]);
      for (const link of links) {
        if (link.channels?.includes(name) && link.panelIds?.includes(panel)) {
          for (const id of link.panelIds) targets.add(id);
        }
      }
      for (const target of targets) {
        const k = key(target, name);
        values.set(k, value);
        for (const listener of listeners.get(k) || []) listener();
      }
    },
    subscribe(panel, name, listener) {
      const k = key(panel, name),
        set = listeners.get(k) || new Set<Listener>();
      set.add(listener);
      listeners.set(k, set);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(k);
      };
    },
  };
}
const PanelChannelContext = createContext<{
  bus: PanelBus;
  panelId: string;
} | null>(null);
export function PanelChannelProvider({
  bus,
  panelId,
  children,
}: {
  bus: PanelBus;
  panelId: string;
  children: React.ReactNode;
}) {
  return (
    <PanelChannelContext.Provider value={{ bus, panelId }}>
      {children}
    </PanelChannelContext.Provider>
  );
}
/** Standalone components retain independent local state when no panel context exists. */
export function usePanelChannel<T>(
  name: string,
): readonly [T | undefined, (value: T) => void] {
  const context = useContext(PanelChannelContext);
  const [local, setLocal] = useState<T>();
  const subscribe = useCallback(
    (listener: () => void) =>
      context
        ? context.bus.subscribe(context.panelId, name, listener)
        : () => {},
    [context?.bus, context?.panelId, name],
  );
  const snapshot = useCallback(
    () => context?.bus.get(context.panelId, name),
    [context?.bus, context?.panelId, name],
  );
  const shared = useSyncExternalStore(subscribe, snapshot, snapshot);
  const publish = useCallback(
    (value: T) => {
      if (context) context.bus.publish(context.panelId, name, value);
      else setLocal(value);
    },
    [context?.bus, context?.panelId, name],
  );
  return [context ? (shared as T | undefined) : local, publish] as const;
}
