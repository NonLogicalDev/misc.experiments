import type { ComponentType } from "react";
import type { Media } from "../model/types";

export type FileActionProps = Media & { url: string; name: string; hint?: Media; source?: string; inputs?: Record<string, string> };
const actions = new Map<string, ComponentType<FileActionProps>>();

// File actions are independent of the default preview. For example, a scene
// can have both a 3D renderer and a structural inspector.
export function registerFileAction(id: string, Action: ComponentType<FileActionProps>) {
  if (actions.has(id)) throw Error("File action already registered for " + id);
  actions.set(id, Action);
  return () => { if (actions.get(id) === Action) actions.delete(id); };
}

export function FileActions(props: FileActionProps) {
  return <>{Array.from(actions, ([id, Action]) => <Action key={id} {...props} />)}</>;
}
