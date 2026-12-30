import { useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import type { Node, Project, Selection } from "../model/types";

type Address = Extract<Selection, { kind: "node" }>;

export function nodePatch(node: Node, draft: string) {
  const value = JSON.parse(draft);
  if (!value || Array.isArray(value) || value.id !== node.id)
    throw Error("Keep the original node ID.");
  const before = node as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(value)]);
  return Object.fromEntries(
    [...keys]
      .filter((key) => JSON.stringify(value[key]) !== JSON.stringify(before[key]))
      .map((key) => [key, value[key] ?? null]),
  );
}

export function AmendNode({ node, project, address }: {
  node: Node;
  project: Project;
  address: Address;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { graph, revision, id } = address;
  const used = new Set(project.resources?.filter((r) => r.id === graph).map((r) => r.revision));
  let next = 1;
  while (used.has(String(next))) next++;
  const [target, setTarget] = useState(String(next));
  const [draft, setDraft] = useState(() => JSON.stringify(node, null, 2));
  const filename = graph + "-" + id + ".json";
  const selector = graph + "@" + revision + "/" + id;
  let patch = {};
  let error = "";
  try {
    patch = nodePatch(node, draft);
  } catch (e) {
    error = e instanceof Error ? e.message : "Check the node JSON.";
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,159}$/.test(target) || used.has(target))
    error = "Choose an unused revision name or number.";
  const fields = Object.keys(patch);
  return (
    <>
      <button className="amend-open" onClick={() => dialog.current?.showModal()}>
        <Pencil size={12} /> Amend
      </button>
      <dialog className="file-dialog amendment" ref={dialog} aria-label="Amend graph node">
        <button className="close-file" aria-label="Close amendment" onClick={() => dialog.current?.close()}><X size={17} /></button>
        <h2>Amend {node.title || id}</h2>
        <div className="amend-meta">
          <code>{selector}</code>
          <label>New revision <input value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        </div>
        <textarea aria-label="Node JSON" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div role="status">{error || (fields.length ? "Changed fields · " + fields.join(", ") : "Edit the JSON to prepare a patch.")}</div>
        <p>The viewer is read-only. Save the patch beside the project directory on the workstation and preview it with this command. Add <code>--apply</code> to create the revision. Existing runs stay on revision {revision}.</p>
        {!error && <pre>spheredim amend-node ./{project.id} {selector} --revision {target} --patch ./{filename}</pre>}
        <button className="amend-save" disabled={!!error || !fields.length} onClick={() => {
          const link = document.createElement("a");
          link.download = filename;
          link.href = URL.createObjectURL(new Blob([JSON.stringify(patch, null, 2)], { type: "application/json" }));
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }}>Download patch</button>
      </dialog>
    </>
  );
}
