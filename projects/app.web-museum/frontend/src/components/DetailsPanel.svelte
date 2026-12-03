<script lang="ts">
  import { X } from "@lucide/svelte";
  import { onMount } from "svelte";
  import MetadataEditor from "./MetadataEditor.svelte";
  import { formatBytes, formatDate, pageLabel } from "../lib/format";
  import type { ArchivePage, ArchiveRecord, CollectionRecord, TagRecord } from "../lib/types";

  let {
    archive,
    pages,
    tags,
    collections,
    loading,
    returnFocus,
    closeDetails,
    openArchive,
    onMetadataSaved
  }: {
    archive: ArchiveRecord;
    pages: ArchivePage[];
    tags: TagRecord[];
    collections: CollectionRecord[];
    loading: boolean;
    returnFocus: HTMLElement | null;
    closeDetails: () => void;
    openArchive: (page?: ArchivePage) => void;
    onMetadataSaved: (archive: ArchiveRecord) => void;
  } = $props();

  let metadataDirty = $state(false);
  let metadataBusy = $state(false);
  let pendingAction = $state<(() => void) | null>(null);
  let keepEditing = $state<HTMLButtonElement>();
  let discardButton = $state<HTMLButtonElement>();
  let closeButton = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  let previousFocus: HTMLElement | null = null;

  onMount(() => {
    requestAnimationFrame(() => closeButton?.focus());
    return () => {
      requestAnimationFrame(() => { if (returnFocus?.isConnected) returnFocus.focus(); });
    };
  });

  function requestAction(action: () => void) {
    if (metadataBusy) return;
    if (metadataDirty) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      pendingAction = action;
      requestAnimationFrame(() => keepEditing?.focus());
    } else {
      action();
    }
  }

  function discardChanges() {
    const action = pendingAction;
    pendingAction = null;
    action?.();
  }

  function cancelDiscard() {
    pendingAction = null;
    requestAnimationFrame(() => previousFocus?.focus());
  }

  function handleDiscardKeys(event: KeyboardEvent) {
    if (pendingAction && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelDiscard();
    } else if (pendingAction && event.key === "Tab") {
      if (event.shiftKey && document.activeElement === keepEditing) {
        event.preventDefault();
        discardButton?.focus();
      } else if (!event.shiftKey && document.activeElement === discardButton) {
        event.preventDefault();
        keepEditing?.focus();
      }
    } else if (!pendingAction && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      requestAction(closeDetails);
    } else if (!pendingAction && event.key === "Tab" && panel) {
      const items = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]),a[href],input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'
      )).filter((item) => item.getClientRects().length > 0);
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  }
</script>

<svelte:window onkeydown={handleDiscardKeys} />
<div class="details-backdrop" role="presentation" onclick={() => requestAction(closeDetails)}></div>
<div bind:this={panel} class="details-panel" role="dialog" aria-modal="true" aria-labelledby="archive-details-title" inert={!!pendingAction}>
  <header>
    <div>
      <p class="eyebrow">Archive Details</p>
      <h2 id="archive-details-title">{archive.title}</h2>
      <span>{archive.original_url ?? archive.source_filename}</span>
    </div>
    <button bind:this={closeButton} class="icon-button" type="button" disabled={metadataBusy} aria-label="Close archive details" title="Close" onclick={() => requestAction(closeDetails)}><X size={17} aria-hidden="true" /></button>
  </header>

  <dl class="details-meta">
    <div>
      <dt>Captured</dt>
      <dd>{formatDate(archive.captured_at)}</dd>
    </div>
    <div>
      <dt>Size</dt>
      <dd>{formatBytes(archive.size_bytes)}</dd>
    </div>
    <div>
      <dt>Pages</dt>
      <dd>{archive.page_count}</dd>
    </div>
  </dl>

  <div class="details-actions">
    <button class="primary-button" type="button" disabled={metadataBusy} onclick={() => requestAction(() => openArchive())}>Open Replay</button>
    <a class="secondary-button" href={`/api/archives/${archive.id}/file`} download={archive.source_filename}>Download</a>
  </div>

  <MetadataEditor {archive} {tags} {collections} onSaved={onMetadataSaved} onDirtyChange={(value) => metadataDirty = value} onBusyChange={(value) => metadataBusy = value} />

  <section class="page-list">
    <div class="section-heading">
      <span>Standalone Pages</span>
      <span>{pages.length}</span>
    </div>
    {#if loading}
      <div class="notice">Loading pages...</div>
    {:else if pages.length === 0}
      <div class="notice">No page routes were found.</div>
    {:else}
      {#each pages as page}
        <article class="page-row">
          <div>
            <strong>{pageLabel(page)}</strong>
            <span>{page.url || "Local file"}</span>
            <small>{page.page_type} &middot; {formatDate(page.captured_at ?? archive.captured_at ?? archive.created_at)}</small>
          </div>
          <button class="secondary-button" type="button" disabled={metadataBusy} onclick={() => requestAction(() => openArchive(page))}>Open</button>
        </article>
      {/each}
    {/if}
  </section>
</div>

{#if pendingAction}
  <div class="discard-backdrop" role="presentation"></div>
  <div class="discard-dialog" role="alertdialog" aria-modal="true" aria-labelledby="discard-title" aria-describedby="discard-description">
    <h3 id="discard-title">Discard changes?</h3>
    <p id="discard-description">Your metadata changes have not been saved.</p>
    <div>
      <button bind:this={keepEditing} class="secondary-button" type="button" onclick={cancelDiscard}>Keep editing</button>
      <button bind:this={discardButton} class="primary-button" type="button" onclick={discardChanges}>Discard</button>
    </div>
  </div>
{/if}

<style>
  .discard-backdrop { position:fixed; inset:0; z-index:1100; background:rgba(0,0,0,.6); }
  .discard-dialog { position:fixed; z-index:1101; left:50%; top:50%; transform:translate(-50%,-50%); width:min(400px,calc(100% - 32px)); padding:20px; border:1px solid var(--museum-line); border-radius:10px; background:var(--museum-surface); color:var(--museum-text); box-shadow:0 16px 50px rgba(0,0,0,.3); }
  .discard-dialog h3 { margin:0 0 8px; font-size:1.05rem; }
  .discard-dialog p { margin:0; color:var(--museum-muted); font-size:.9rem; }
  .discard-dialog > div { display:flex; justify-content:flex-end; gap:8px; margin-top:20px; }
  @media(max-width:600px) {
    .details-meta { grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; }
    .details-meta div { padding:8px; }
    .details-meta dd { overflow:visible; white-space:normal; }
  }
  @media(max-width:420px) { .discard-dialog > div > button { flex:1; } }
</style>
