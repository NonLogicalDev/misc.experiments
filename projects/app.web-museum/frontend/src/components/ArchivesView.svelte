<script lang="ts">
  import { groupChronologically } from "../lib/chronology";
  import type { IndexedPage, PresentationMode } from "../lib/model";
  import type { ArchivePage, ArchiveRecord } from "../lib/types";
  import ArchiveCard from "./ArchiveCard.svelte";

  let {
    loading,
    archivesLength,
    presentationMode,
    filteredArchives,
    matchingPagesForArchive,
    openArchive,
    openIndexedPage,
    openDetails,
    removeArchive
  }: {
    loading: boolean;
    archivesLength: number;
    presentationMode: PresentationMode;
    filteredArchives: ArchiveRecord[];
    matchingPagesForArchive: (archive: ArchiveRecord) => IndexedPage[];
    openArchive: (archive: ArchiveRecord, page?: ArchivePage) => void;
    openIndexedPage: (entry: IndexedPage) => void;
    openDetails: (archive: ArchiveRecord) => void;
    removeArchive: (archive: ArchiveRecord) => void;
  } = $props();

  const archiveGroups = $derived(
    groupChronologically(filteredArchives, (archive) => archive.captured_at ?? archive.created_at)
  );
</script>

<section class="section-title archives-count">
  <div>
    <h2>Archives</h2>
  </div>
  <span>{filteredArchives.length} archives</span>
</section>

{#if loading}
  <section class="notice">Loading archives...</section>
{:else if archivesLength === 0}
  <section class="empty-panel">
    <h2>No archives yet</h2>
    <p>Upload a WACZ, WARC, or HTML file to start.</p>
  </section>
{:else if filteredArchives.length === 0}
  <section class="empty-panel">
    <h2>No matches</h2>
    <p>Try a shorter search term or clear filters.</p>
  </section>
{:else}
  <div class="chronology-stack">
    {#each archiveGroups as group}
      <section class="chronology-group">
        <header>
          <h3>{group.label}</h3>
          <span>{group.items.length}</span>
        </header>
        <div class:archive-list={presentationMode === "table"} class="archive-grid">
          {#each group.items as archive}
            <ArchiveCard
              {archive}
              matchedPages={matchingPagesForArchive(archive)}
              {openArchive}
              {openIndexedPage}
              {openDetails}
              {removeArchive}
            />
          {/each}
        </div>
      </section>
    {/each}
  </div>
{/if}
