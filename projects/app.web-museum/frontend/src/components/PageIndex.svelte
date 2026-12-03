<script lang="ts">
  import { groupChronologically } from "../lib/chronology";
  import { formatDate, hostname, pageLabel } from "../lib/format";
  import type { IndexedPage, PresentationMode } from "../lib/model";
  import type { ArchiveRecord } from "../lib/types";
  import PageTable from "./PageTable.svelte";

  let {
    loading,
    pagesLoading,
    archivesLength,
    indexedPagesLength,
    presentationMode,
    filteredPages,
    openDetails,
    openIndexedPage
  }: {
    loading: boolean;
    pagesLoading: boolean;
    archivesLength: number;
    indexedPagesLength: number;
    presentationMode: PresentationMode;
    filteredPages: IndexedPage[];
    openDetails: (archive: ArchiveRecord) => void;
    openIndexedPage: (entry: IndexedPage) => void;
  } = $props();

  const pageGroups = $derived(
    groupChronologically(
      filteredPages,
      (entry) => entry.page.captured_at ?? entry.archive.captured_at ?? entry.archive.created_at
    )
  );
</script>

<section class="section-title">
  <div>
    <h2>Page Index</h2>
    <p>Pages and entry points in your archives</p>
  </div>
  <span>{filteredPages.length} pages</span>
</section>

{#if loading || pagesLoading}
  <section class="notice">Loading pages...</section>
{:else if archivesLength === 0}
  <section class="empty-panel">
    <h2>No pages yet</h2>
    <p>Upload an archive to index its recorded pages.</p>
  </section>
{:else if indexedPagesLength === 0}
  <section class="empty-panel">
    <h2>No page routes found</h2>
    <p>The uploaded archives did not expose standalone page entries.</p>
  </section>
{:else if filteredPages.length === 0}
  <section class="empty-panel">
    <h2>No matches</h2>
    <p>Try searching by title, URL, archive, or tag.</p>
  </section>
{:else if presentationMode === "table"}
  <PageTable pages={filteredPages} {openDetails} {openIndexedPage} />
{:else}
  <div class="chronology-stack">
    {#each pageGroups as group}
      <section class="chronology-group">
        <header>
          <h3>{group.label}</h3>
          <span>{group.items.length}</span>
        </header>
        <div class="page-index">
          {#each group.items as entry}
            <article class="page-index-row">
              <div class="page-route-mark">
                {entry.page.page_type === "page" ? "P" : "R"}
              </div>
              <div class="page-index-main">
                <strong>{pageLabel(entry.page)}</strong>
                <span>{entry.page.url || "Local file"}</span>
                <small>{entry.archive.title} &middot; {hostname(entry.page.url)} &middot; {formatDate(entry.page.captured_at ?? entry.archive.captured_at ?? entry.archive.created_at)}</small>
              </div>
              <div class="page-index-actions">
                <button class="secondary-button" type="button" onclick={() => openDetails(entry.archive)}>Details</button>
                <button class="secondary-button" type="button" onclick={() => openIndexedPage(entry)}>Open</button>
              </div>
            </article>
          {/each}
        </div>
      </section>
    {/each}
  </div>
{/if}
