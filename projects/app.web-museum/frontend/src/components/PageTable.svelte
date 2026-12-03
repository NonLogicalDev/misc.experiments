<script lang="ts">
  import { groupChronologically } from "../lib/chronology";
  import { formatDate, hostname, pageLabel, urlPath } from "../lib/format";
  import type { IndexedPage } from "../lib/model";
  import type { ArchiveRecord } from "../lib/types";

  let {
    pages,
    openDetails,
    openIndexedPage
  }: {
    pages: IndexedPage[];
    openDetails: (archive: ArchiveRecord) => void;
    openIndexedPage: (entry: IndexedPage) => void;
  } = $props();

  const groups = $derived(
    groupChronologically(
      pages,
      (entry) => entry.page.captured_at ?? entry.archive.captured_at ?? entry.archive.created_at
    )
  );

  function tagNames(entry: IndexedPage) {
    return entry.archive.tags.map((tag) => tag.name).join(", ");
  }
</script>

<p class="table-scroll-hint">Scroll horizontally to see all columns</p>
<!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll region must be keyboard-focusable.) -->
<section class="table-shell" aria-label="Pages table, scroll horizontally for more columns" tabindex="0">
  <table class="data-table">
    <thead>
      <tr>
        <th>Page</th>
        <th>Archive</th>
        <th>Domain</th>
        <th>Path</th>
        <th>Type</th>
        <th>Captured</th>
        <th>Tags</th>
        <th>Actions</th>
      </tr>
    </thead>
    <tbody>
      {#each groups as group}
        <tr class="table-group-row">
          <th colspan="8">
            <span>{group.label}</span>
            <small>{group.items.length}</small>
          </th>
        </tr>
        {#each group.items as entry}
          <tr>
            <td class="primary-table-cell">
              <button class="table-title" type="button" onclick={() => openIndexedPage(entry)}>
                <strong>{pageLabel(entry.page)}</strong>
                <span>{entry.page.url || "Local file"}</span>
              </button>
            </td>
            <td class="table-muted">{entry.archive.title}</td>
            <td>{hostname(entry.page.url)}</td>
            <td class="table-muted">{entry.page.url ? (urlPath(entry.page.url) || "/") : "—"}</td>
            <td>{entry.page.page_type}</td>
            <td>{formatDate(entry.page.captured_at ?? entry.archive.captured_at ?? entry.archive.created_at)}</td>
            <td class="table-muted">{entry.archive.tags.length > 0 ? tagNames(entry) : "No tags"}</td>
            <td>
              <div class="table-actions">
                <button class="secondary-button" type="button" onclick={() => openDetails(entry.archive)}>Details</button>
                <button class="secondary-button" type="button" onclick={() => openIndexedPage(entry)}>Open</button>
              </div>
            </td>
          </tr>
        {/each}
      {/each}
    </tbody>
  </table>
</section>
