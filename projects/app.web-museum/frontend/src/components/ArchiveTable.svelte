<script lang="ts">
  import { groupChronologically } from "../lib/chronology";
  import { formatBytes, formatDate, hostname, pageLabel, urlPath } from "../lib/format";
  import type { IndexedPage } from "../lib/model";
  import type { ArchivePage, ArchiveRecord } from "../lib/types";

  let {
    archives,
    matchingPagesForArchive,
    openArchive,
    openIndexedPage,
    openDetails,
    removeArchive
  }: {
    archives: ArchiveRecord[];
    matchingPagesForArchive: (archive: ArchiveRecord) => IndexedPage[];
    openArchive: (archive: ArchiveRecord, page?: ArchivePage) => void;
    openIndexedPage: (entry: IndexedPage) => void;
    openDetails: (archive: ArchiveRecord) => void;
    removeArchive: (archive: ArchiveRecord) => void;
  } = $props();

  const groups = $derived(
    groupChronologically(archives, (archive) => archive.captured_at ?? archive.created_at)
  );

  function tagNames(archive: ArchiveRecord) {
    return archive.tags.map((tag) => tag.name).join(", ");
  }
</script>

<section class="table-shell" aria-label="Archives table">
  <table class="data-table">
    <thead>
      <tr>
        <th>Snapshot</th>
        <th>Domain</th>
        <th>Tags</th>
        <th>Pages</th>
        <th>Captured</th>
        <th>Size</th>
        <th>Actions</th>
      </tr>
    </thead>
    <tbody>
      {#each groups as group}
        <tr class="table-group-row">
          <th colspan="7">
            <span>{group.label}</span>
            <small>{group.items.length}</small>
          </th>
        </tr>
        {#each group.items as archive}
          {@const matchedPages = matchingPagesForArchive(archive)}
          <tr>
            <td class="primary-table-cell">
              <button class="table-title" type="button" onclick={() => openArchive(archive)}>
                <strong>{archive.title}</strong>
                <span>{archive.original_url ?? archive.source_filename}</span>
              </button>
              {#if matchedPages.length > 0}
                <div class="table-matches">
                  <span>Matched pages</span>
                  {#each matchedPages as entry}
                    <button type="button" onclick={() => openIndexedPage(entry)}>
                      <strong>{pageLabel(entry.page)}</strong>
                      <small>{urlPath(entry.page.url) || entry.page.url}</small>
                    </button>
                  {/each}
                </div>
              {/if}
            </td>
            <td>{hostname(archive.original_url)}</td>
            <td class="table-muted">{archive.tags.length > 0 ? tagNames(archive) : "No tags"}</td>
            <td>{archive.page_count}</td>
            <td>{formatDate(archive.captured_at ?? archive.created_at)}</td>
            <td>{formatBytes(archive.size_bytes)}</td>
            <td>
              <div class="table-actions">
                <button class="secondary-button" type="button" onclick={() => openDetails(archive)}>Details</button>
                <button class="secondary-button" type="button" onclick={() => openArchive(archive)}>Open</button>
                <button class="icon-button danger" type="button" title="Delete archive" onclick={() => removeArchive(archive)}>x</button>
              </div>
            </td>
          </tr>
        {/each}
      {/each}
    </tbody>
  </table>
</section>
