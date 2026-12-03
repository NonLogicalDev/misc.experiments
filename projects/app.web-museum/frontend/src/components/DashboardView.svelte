<script lang="ts">
  import type { IndexedPage, PresentationMode } from "../lib/model";
  import type { ArchivePage, ArchiveRecord } from "../lib/types";
  import ArchiveCard from "./ArchiveCard.svelte";

  let {
    loading,
    archivesLength,
    totalPages,
    tagsLength,
    recentArchives,
    presentationMode,
    matchingPagesForArchive,
    openArchive,
    openIndexedPage,
    openDetails,
    removeArchive
  }: {
    loading: boolean;
    archivesLength: number;
    totalPages: number;
    tagsLength: number;
    recentArchives: ArchiveRecord[];
    presentationMode: PresentationMode;
    matchingPagesForArchive: (archive: ArchiveRecord) => IndexedPage[];
    openArchive: (archive: ArchiveRecord, page?: ArchivePage) => void;
    openIndexedPage: (entry: IndexedPage) => void;
    openDetails: (archive: ArchiveRecord) => void;
    removeArchive: (archive: ArchiveRecord) => void;
  } = $props();
</script>

<section class="stats-grid" aria-label="Library stats">
  <article class="stat-card">
    <span>Archives</span>
    <strong>{archivesLength}</strong>
  </article>
  <article class="stat-card">
    <span>Pages</span>
    <strong>{totalPages}</strong>
  </article>
  <article class="stat-card">
    <span>Tags</span>
    <strong>{tagsLength}</strong>
  </article>
</section>

{#if loading}
  <section class="notice">Loading snapshots...</section>
{:else if archivesLength === 0}
  <section class="empty-panel">
    <h2>No snapshots yet</h2>
    <p>Upload a WACZ, WARC, or HTML file to start building your library.</p>
  </section>
{:else if recentArchives.length === 0}
  <section class="empty-panel">
    <h2>No matches</h2>
    <p>Try a shorter search term or clear filters.</p>
  </section>
{:else}
  <section class:archive-list={presentationMode === "table"} class="archive-grid">
    {#each recentArchives as archive}
      <ArchiveCard
        {archive}
        matchedPages={matchingPagesForArchive(archive)}
        {openArchive}
        {openIndexedPage}
        {openDetails}
        {removeArchive}
      />
    {/each}
  </section>
{/if}
