import { useEffect, useRef, useState } from 'react';
import { backend } from './types';

// A single scan starts only after the complete folder selection is confirmed.
export function FolderQueue({ onClose, onStart }: { onClose: () => void; onStart: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const locked = choosing || starting;

  useEffect(() => { dialog.current?.showModal(); }, []);

  const choose = async () => {
    const api = backend();
    if (!api) { setError('Open Sample Space as a desktop app to choose folders.'); return; }
    setChoosing(true); setError(''); setNote('');
    try {
      const path = await api.ChooseDirectory();
      if (path) {
        if (paths.includes(path)) setNote('That folder is already in this selection.');
        else setPaths(current => [...current, path]);
      }
    } catch (reason) { setError(`Could not choose folder: ${String(reason)}`); }
    finally { setChoosing(false); }
  };
  const scan = async () => {
    const api = backend();
    if (!api || !paths.length) return;
    setStarting(true); setError(''); setNote('');
    try { await api.StartScanDirectories(paths); onStart(); }
    catch (reason) { setError(`Could not scan folders: ${String(reason)}`); setStarting(false); }
  };
  return <dialog ref={dialog} className="folder-queue" aria-labelledby="folder-queue-title" onCancel={event => { event.preventDefault(); if (!locked) onClose(); }}>
    <h2 id="folder-queue-title">Add sample folders</h2>
    <p>Choose one or more folders. Their sounds will be scanned together.</p>
    <button type="button" onClick={() => void choose()} disabled={locked}>{choosing ? 'Choosing…' : 'Choose folder…'}</button>
    {paths.length > 0 ? <ul className="folder-queue-list" aria-label="Folders to scan">{paths.map(path => <li key={path}><span title={path}>{path}</span><button type="button" disabled={locked} aria-label={`Remove ${path} from selection`} onClick={() => setPaths(current => current.filter(item => item !== path))}>Remove</button></li>)}</ul> : <p className="folder-queue-empty">No folders selected yet.</p>}
    {note && <p className="folder-queue-note" role="status">{note}</p>}
    {error && <p className="folder-queue-error" role="alert">{error}</p>}
    <div className="folder-queue-actions"><button type="button" onClick={onClose} disabled={locked}>Cancel</button><button type="button" onClick={() => void scan()} disabled={locked || !paths.length}>{starting ? 'Starting…' : `Scan ${paths.length || ''} ${paths.length === 1 ? 'folder' : 'folders'}`}</button></div>
  </dialog>;
}
