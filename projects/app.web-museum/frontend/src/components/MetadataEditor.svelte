<script lang="ts">
  import { marked } from "marked";
  import DOMPurify from "dompurify";
  import { Plus, X } from "@lucide/svelte";
  import { updateArchiveMetadata } from "../lib/api";
  import type { ArchiveRecord, CollectionRecord, TagRecord } from "../lib/types";

  let { archive, tags, collections, onSaved, onDirtyChange, onBusyChange }: {
    archive: ArchiveRecord;
    tags: TagRecord[];
    collections: CollectionRecord[];
    onSaved: (archive: ArchiveRecord) => void;
    onDirtyChange: (dirty: boolean) => void;
    onBusyChange: (busy: boolean) => void;
  } = $props();

  let editing = $state(false);
  let preview = $state(false);
  let saving = $state(false);
  let error = $state("");
  let title = $state("");
  let summary = $state("");
  let selectedTags = $state<string[]>([]);
  let selectedCollections = $state<string[]>([]);
  let addedTags = $state<string[]>([]);
  let addedCollections = $state<string[]>([]);
  let newTag = $state("");
  let newCollection = $state("");

  let dirty = $derived(
    editing && (
      summary !== (archive.summary ?? "") ||
      title !== archive.title ||
      [...selectedTags].sort().join("\u0000") !== archive.tags.map((tag) => tag.id).sort().join("\u0000") ||
      [...selectedCollections].sort().join("\u0000") !== (archive.collections ?? []).map((item) => item.id).sort().join("\u0000") ||
      addedTags.length > 0 || addedCollections.length > 0 || !!newTag.trim() || !!newCollection.trim()
    )
  );
  $effect(() => { onDirtyChange(dirty); });
  $effect(() => { onBusyChange(saving); });

  // Switching archives must never carry draft metadata to the next item.
  $effect(() => {
    archive.id;
    editing = false;
    resetDraft();
  });

  function resetDraft() {
    summary = archive.summary ?? "";
    title = archive.title;
    selectedTags = archive.tags.map((item) => item.id);
    selectedCollections = (archive.collections ?? []).map((item) => item.id);
    addedTags = [];
    addedCollections = [];
    newTag = "";
    newCollection = "";
    preview = false;
    error = "";
  }

  function toggle(values: string[], id: string) {
    return values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
  }

  function addName(kind: "tag" | "collection") {
    const value = (kind === "tag" ? newTag : newCollection).trim();
    if (!value) return;
    if (value.length > 80) {
      error = "Names must be 80 characters or fewer.";
      return;
    }
    const items = kind === "tag" ? tags : collections;
    const match = items.find((item) => item.name.toLocaleLowerCase() === value.toLocaleLowerCase());
    if (kind === "tag") {
      if (match) selectedTags = [...new Set([...selectedTags, match.id])];
      else if (!addedTags.some((name) => name.toLocaleLowerCase() === value.toLocaleLowerCase())) addedTags = [...addedTags, value];
      newTag = "";
    } else {
      if (match) selectedCollections = [...new Set([...selectedCollections, match.id])];
      else if (!addedCollections.some((name) => name.toLocaleLowerCase() === value.toLocaleLowerCase())) addedCollections = [...addedCollections, value];
      newCollection = "";
    }
    error = "";
  }

  function renderedMarkdown(value: string): string {
    // Markdown may contain HTML and unsafe links. Sanitize the generated markup
    // before inserting it into the app, including in the editing preview.
    return DOMPurify.sanitize(marked.parse(value, { async: false }), {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "iframe", "form", "object", "embed"]
    });
  }

  async function save() {
    if (saving) return;
    error = "";
    if (!title.trim()) {
      error = "Enter a title for this archive.";
      return;
    }
    if (newTag.trim()) addName("tag");
    if (newCollection.trim()) addName("collection");
    if (error) return;
    saving = true;
    try {
      const updated = await updateArchiveMetadata(archive.id, {
        title: title.trim(),
        summary,
        tag_ids: selectedTags,
        tag_names: addedTags,
        collection_ids: selectedCollections,
        collection_names: addedCollections
      });
      editing = false;
      onSaved(updated);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : "Could not save metadata. Try again.";
    } finally {
      saving = false;
    }
  }
</script>

<section class="metadata" aria-labelledby="metadata-heading">
  <div class="metadata-header">
    <h3 id="metadata-heading">Metadata</h3>
    {#if !editing}
      <button type="button" class="secondary-button compact-button" onclick={() => { resetDraft(); editing = true; }}>
        Edit
      </button>
    {/if}
  </div>

  {#if editing}
    <div class="editor">
      <div class="title-editor">
        <label for="archive-title">Title</label>
        <input id="archive-title" bind:value={title} maxlength="512" />
        {#if archive.original_title}
          <button type="button" class="reset-title" onclick={() => title = archive.original_title ?? title}>Reset to captured title</button>
        {/if}
      </div>
      <div class="editor-heading">
        <label for="archive-summary">Summary</label>
        <div class="view-switch" role="group" aria-label="Summary editor view">
          <button type="button" class:active={!preview} aria-pressed={!preview} onclick={() => preview = false}>Write</button>
          <button type="button" class:active={preview} aria-pressed={preview} onclick={() => preview = true}>Preview</button>
        </div>
      </div>
      {#if preview}
        <div class="markdown preview" aria-label="Summary preview">
          {#if summary.trim()}
            {@html renderedMarkdown(summary)}
          {:else}
            <span class="muted">Nothing to preview yet.</span>
          {/if}
        </div>
      {:else}
        <textarea id="archive-summary" bind:value={summary} rows="5" maxlength="262144" placeholder="Add a note about this archive"></textarea>
      {/if}
      <p class="hint">Markdown supported · links, lists, emphasis, and code</p>

      <fieldset>
        <legend>Collections</legend>
        <p class="hint">Group this archive into one or more collections.</p>
        <div class="choices">
          {#each collections as collection}
            <label class:selected={selectedCollections.includes(collection.id)}>
              <input type="checkbox" checked={selectedCollections.includes(collection.id)} onchange={() => selectedCollections = toggle(selectedCollections, collection.id)} />
              <span>{collection.name}</span>
            </label>
          {/each}
          {#each addedCollections as name}
            <button class="pending" type="button" onclick={() => addedCollections = addedCollections.filter((item) => item !== name)} aria-label={`Remove new collection ${name}`}>
              {name}<X size={13} aria-hidden="true" />
            </button>
          {/each}
        </div>
        <div class="add-row">
          <input aria-label="New collection" bind:value={newCollection} maxlength="80" placeholder="New collection" onkeydown={(event) => { if (event.key === "Enter") { event.preventDefault(); addName("collection"); } }} />
          <button type="button" class="secondary-button compact-button" disabled={!newCollection.trim()} onclick={() => addName("collection")}><Plus size={15} aria-hidden="true" /> Add</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Tags</legend>
        <div class="choices">
          {#each tags as tag}
            <label class:selected={selectedTags.includes(tag.id)}>
              <input type="checkbox" checked={selectedTags.includes(tag.id)} onchange={() => selectedTags = toggle(selectedTags, tag.id)} />
              <span>{tag.name}</span>
            </label>
          {/each}
          {#each addedTags as name}
            <button class="pending" type="button" onclick={() => addedTags = addedTags.filter((item) => item !== name)} aria-label={`Remove new tag ${name}`}>
              {name}<X size={13} aria-hidden="true" />
            </button>
          {/each}
        </div>
        <div class="add-row">
          <input aria-label="New tag" bind:value={newTag} maxlength="80" placeholder="New tag" onkeydown={(event) => { if (event.key === "Enter") { event.preventDefault(); addName("tag"); } }} />
          <button type="button" class="secondary-button compact-button" disabled={!newTag.trim()} onclick={() => addName("tag")}><Plus size={15} aria-hidden="true" /> Add</button>
        </div>
      </fieldset>

      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="editor-actions">
        <button type="button" class="secondary-button" disabled={saving} onclick={() => { editing = false; resetDraft(); }}>Cancel</button>
        <button type="button" class="primary-button" disabled={saving} onclick={save}>{saving ? "Saving…" : "Save metadata"}</button>
      </div>
    </div>
  {:else}
    <div class="metadata-display">
      <div>
        <h4>Summary</h4>
        {#if archive.summary?.trim()}
          <div class="markdown">{@html renderedMarkdown(archive.summary)}</div>
        {:else}
          <p class="muted">Add a note about this archive.</p>
        {/if}
      </div>
      <div>
        <h4>Collections</h4>
        {#if archive.collections?.length}
          <div class="display-chips">{#each archive.collections as collection}<span>{collection.name}</span>{/each}</div>
        {:else}<p class="muted">No collections</p>{/if}
      </div>
      <div>
        <h4>Tags</h4>
        {#if archive.tags.length}
          <div class="display-chips">{#each archive.tags as tag}<span>{tag.name}</span>{/each}</div>
        {:else}<p class="muted">No tags</p>{/if}
      </div>
    </div>
  {/if}
</section>

<style>
  .metadata { display:grid; gap:14px; padding:18px 0; border-bottom:1px solid var(--museum-line); color:var(--museum-text); }
  .metadata-header,.editor-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; }
  .metadata h3,.metadata h4 { margin:0; color:var(--museum-text); font:inherit; font-weight:600; font-size:.9rem; line-height:1.3; }
  .metadata h4 { font-size:.76rem; color:var(--museum-muted); }
  .metadata-display,.editor { display:grid; gap:16px; min-width:0; }
  .metadata-display > div { display:grid; gap:7px; min-width:0; }
  .muted,.hint { margin:0; color:var(--museum-muted); font-size:.8rem; line-height:1.4; }
  .editor-heading label,legend { font-size:.85rem; font-weight:650; color:var(--museum-text); }
  .title-editor { display:grid; gap:8px; }
  .title-editor label { font-size:.85rem; font-weight:650; color:var(--museum-text); }
  .title-editor input { min-width:0; padding:10px 12px; border:1px solid var(--museum-line); border-radius:7px; color:var(--museum-text); background:var(--museum-bg); font:inherit; }
  .reset-title { justify-self:start; border:0; padding:0; background:none; color:var(--museum-accent); font-size:.78rem; }
  .view-switch { display:flex; border:1px solid var(--museum-line); border-radius:7px; padding:2px; }
  .view-switch button { border:0; background:transparent; color:var(--museum-muted); padding:5px 9px; border-radius:5px; font-size:.78rem; }
  .view-switch button.active { color:var(--museum-text); background:var(--museum-selected); }
  textarea,.add-row input { width:100%; min-width:0; padding:10px 12px; border:1px solid var(--museum-line); border-radius:7px; color:var(--museum-text); background:var(--museum-bg); font:inherit; }
  textarea:focus-visible { outline:2px solid var(--museum-accent); outline-offset:2px; }
  textarea { resize:vertical; min-height:128px; line-height:1.5; }
  fieldset { border:0; padding:0; margin:0; display:grid; gap:8px; min-width:0; }
  legend { padding:0; margin-bottom:8px; }
  .choices,.display-chips { display:flex; gap:6px; flex-wrap:wrap; min-width:0; max-width:100%; }
  .choices:empty { display:none; }
  .choices label,.pending,.display-chips span { display:inline-flex; align-items:center; gap:6px; min-width:0; max-width:100%; min-height:30px; padding:4px 9px; border:1px solid var(--museum-line); border-radius:6px; color:var(--museum-muted); background:transparent; font-size:.8rem; overflow-wrap:anywhere; }
  .choices label span { min-width:0; overflow-wrap:anywhere; }
  .choices label { cursor:pointer; }
  .choices label.selected,.pending { color:var(--museum-text); background:var(--museum-selected); }
  .choices label input { flex:none; margin:0; accent-color:var(--museum-action); }
  .add-row { display:flex; align-items:stretch; gap:8px; }
  .add-row input { padding:7px 10px; }
  .add-row button { display:inline-flex; align-items:center; gap:4px; white-space:nowrap; }
  .editor-actions { display:flex; justify-content:flex-end; gap:8px; }
  .error { margin:0; color:var(--museum-danger); font-size:.85rem; }
  .markdown { overflow-wrap:anywhere; font-size:.87rem; line-height:1.55; }
  .preview { min-height:128px; padding:10px 12px; border:1px solid var(--museum-line); border-radius:7px; background:var(--museum-bg); }
  .markdown :global(> :first-child) { margin-top:0; }
  .markdown :global(> :last-child) { margin-bottom:0; }
  .markdown :global(a) { color:var(--museum-accent); }
  .markdown :global(pre) { overflow:auto; padding:10px; border-radius:6px; background:var(--museum-bg); }
  .markdown :global(img) { max-width:100%; height:auto; }
  @media(max-width:420px) { .editor-actions > button { flex:1; } }
</style>
