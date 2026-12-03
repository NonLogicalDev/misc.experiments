<script lang="ts">
  import { ArrowUpRight, Ellipsis, Info, Trash2 } from "@lucide/svelte";
  import { formatBytes, formatDate, hostname, pageLabel, urlPath } from "../lib/format";
  import type { IndexedPage } from "../lib/model";
  import type { ArchivePage, ArchiveRecord } from "../lib/types";

  let thumbnailUnavailable = $state(false);
  let actionsMenu: HTMLDetailsElement;
  let actionsSummary: HTMLElement;
  let thumbnailAttempt = $state(0);
  let retryTimer: number | undefined;
  const retryDelays = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 60_000];

  let {
    archive,
    matchedPages,
    openArchive,
    openIndexedPage,
    openDetails,
    removeArchive
  }: {
    archive: ArchiveRecord;
    matchedPages: IndexedPage[];
    openArchive: (archive: ArchiveRecord, page?: ArchivePage) => void;
    openIndexedPage: (entry: IndexedPage) => void;
    openDetails: (archive: ArchiveRecord) => void;
    removeArchive: (archive: ArchiveRecord) => void;
  } = $props();

  // Thumbnails are generated asynchronously after an archive is imported.
  $effect(() => {
    archive.id;
    thumbnailUnavailable = false;
    thumbnailAttempt = 0;
    return () => {
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      retryTimer = undefined;
    };
  });

  function retryThumbnail() {
    thumbnailUnavailable = true;
    if (thumbnailAttempt >= retryDelays.length || retryTimer !== undefined) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      thumbnailAttempt += 1;
      thumbnailUnavailable = false;
    }, retryDelays[thumbnailAttempt]);
  }

  function closeActions() {
    actionsMenu.open = false;
    // Details restores focus to its opener when it closes.
    actionsSummary.focus();
  }
</script>

<article class="archive-card">
  <div class="archive-date"><time datetime={archive.captured_at ?? archive.created_at ?? undefined}>{formatDate(archive.captured_at ?? archive.created_at)}</time><span aria-hidden="true"></span></div>
  <button class="archive-preview" type="button" aria-label={`Open ${archive.title}`} onclick={() => openArchive(archive)}>
    {#if thumbnailUnavailable}
      <span class="thumbnail-unavailable">{thumbnailAttempt < retryDelays.length ? "Preparing preview…" : "Preview unavailable"}</span>
    {:else}
      <img src={`/api/archives/${encodeURIComponent(archive.id)}/thumbnail?attempt=${thumbnailAttempt}`} alt="" loading="lazy" onerror={retryThumbnail} />
    {/if}
  </button>
  <div class="archive-body">
    <div class="archive-title-row">
      <button class="archive-open" type="button" onclick={() => openArchive(archive)}><span class="archive-title">{archive.title}</span></button>
      <details bind:this={actionsMenu} class="archive-more"><summary bind:this={actionsSummary} aria-label={`Actions for ${archive.title}`}><Ellipsis size={18} aria-hidden="true" /></summary><footer class="archive-actions">
        <button class="archive-action" type="button" aria-label={`Details for ${archive.title}`} onclick={() => { closeActions(); openDetails(archive); }}><Info size={15} aria-hidden="true" /> Details</button>
        <button class="archive-action" type="button" aria-label={`Open ${archive.title}`} onclick={() => { closeActions(); openArchive(archive); }}><ArrowUpRight size={15} aria-hidden="true" /> Open archive</button>
        <button class="archive-action danger" type="button" aria-label={`Delete ${archive.title}`} onclick={() => { closeActions(); removeArchive(archive); }}><Trash2 size={15} aria-hidden="true" /> Delete</button>
      </footer></details>
    </div>
    <div class="archive-footer">
      <span class="archive-url">{hostname(archive.original_url) || archive.source_filename}</span><span class="archive-format">{archive.format?.toUpperCase() ?? "WACZ"}</span><span class="archive-card-tags">
        {#each archive.tags.slice(0, 2) as tag}<span class="tag-pill">{tag.name}</span>{/each}
        {#if archive.tags.length > 2}<span class="tag-pill muted">+{archive.tags.length - 2}</span>{/if}
      </span>

      <span>{formatBytes(archive.size_bytes)}</span>
    </div>
    {#if matchedPages.length > 0}
      <div class="matched-pages">
        <span>Matched pages</span>
        {#each matchedPages as entry}
          <button type="button" onclick={() => openIndexedPage(entry)}>
            <strong>{pageLabel(entry.page)}</strong>
            <small>{urlPath(entry.page.url) || entry.page.url}</small>
          </button>
        {/each}
      </div>
    {/if}
  </div>
</article>
