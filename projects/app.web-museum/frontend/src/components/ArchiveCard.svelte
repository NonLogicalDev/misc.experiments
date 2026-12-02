<script lang="ts">
  import { formatDate, hostname, pageLabel, urlPath } from "../lib/format";
  import type { IndexedPage } from "../lib/model";
  import type { ArchivePage, ArchiveRecord } from "../lib/types";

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
</script>

<article class="archive-card">
  <button class="preview-strip" type="button" onclick={() => openArchive(archive)}>
    <span class="preview-host">{hostname(archive.original_url)}</span>
    <span class="preview-title">{archive.title}</span>
  </button>
  <div class="archive-body">
    <button class="archive-open" type="button" onclick={() => openArchive(archive)}>
      <span class="archive-title">{archive.title}</span>
      <span class="archive-url">{archive.original_url ?? archive.source_filename}</span>
    </button>
    <div class="archive-footer">
      <span class="archive-card-tags">
        {#if archive.tags.length > 0}
          {#each archive.tags.slice(0, 2) as tag}
            <span class="tag-pill">{tag.name}</span>
          {/each}
          {#if archive.tags.length > 2}
            <span class="tag-pill muted">+{archive.tags.length - 2}</span>
          {/if}
        {:else}
          <span class="tag-pill muted">No tags</span>
        {/if}
      </span>
      <span>{archive.page_count} pages</span>
      <span>{formatDate(archive.captured_at ?? archive.created_at)}</span>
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
  <footer class="archive-actions">
    <button class="secondary-button" type="button" onclick={() => openDetails(archive)}>Details</button>
    <button class="secondary-button" type="button" onclick={() => openArchive(archive)}>Open</button>
    <button class="icon-button danger" type="button" title="Delete archive" onclick={() => removeArchive(archive)}>x</button>
  </footer>
</article>
