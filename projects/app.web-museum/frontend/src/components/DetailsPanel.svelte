<script lang="ts">
  import { Plus, X } from "@lucide/svelte";
  import { formatBytes, formatDate, pageLabel } from "../lib/format";
  import type { ArchivePage, ArchiveRecord, TagRecord } from "../lib/types";

  let {
    archive,
    pages,
    tags,
    loading,
    tagsSaving,
    tagIds,
    adHocTagNames,
    newTagName = $bindable(""),
    closeDetails,
    openArchive,
    saveTags,
    addAdHocTag,
    toggleTag,
    removeAdHocTag
  }: {
    archive: ArchiveRecord;
    pages: ArchivePage[];
    tags: TagRecord[];
    loading: boolean;
    tagsSaving: boolean;
    tagIds: string[];
    adHocTagNames: string[];
    newTagName: string;
    closeDetails: () => void;
    openArchive: (page?: ArchivePage) => void;
    saveTags: () => void;
    addAdHocTag: (event: SubmitEvent) => void;
    toggleTag: (tagId: string) => void;
    removeAdHocTag: (name: string) => void;
  } = $props();
</script>

<div class="details-backdrop" role="presentation" onclick={closeDetails}></div>
<aside class="details-panel" aria-label="Archive details">
  <header>
    <div>
      <p class="eyebrow">Archive Details</p>
      <h2>{archive.title}</h2>
      <span>{archive.original_url ?? archive.source_filename}</span>
    </div>
    <button class="icon-button" type="button" aria-label="Close archive details" title="Close" onclick={closeDetails}><X size={17} aria-hidden="true" /></button>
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
    <button class="primary-button" type="button" onclick={() => openArchive()}>Open Replay</button>
    <a class="secondary-button" href={`/api/archives/${archive.id}/file`} download={archive.source_filename}>Download</a>
  </div>

  <section class="tag-editor">
    <div class="section-heading tag-editor-heading">
      <span>Tags</span>
      <button class="secondary-button compact-button" type="button" disabled={tagsSaving} onclick={saveTags}>
        {tagsSaving ? "Saving..." : "Save"}
      </button>
    </div>
    <form class="tag-adder" onsubmit={addAdHocTag}>
      <input bind:value={newTagName} type="text" placeholder="Add tag" />
      <button type="submit" aria-label="Add tag"><Plus size={16} aria-hidden="true" /></button>
    </form>
    <div class="tag-picker">
      {#if tags.length === 0 && adHocTagNames.length === 0}
        <span class="sidebar-muted">Add a tag here and it will be created when you save.</span>
      {:else}
        {#each tags as tag}
          <label class:checked={tagIds.includes(tag.id)} class="check-pill">
            <input
              type="checkbox"
              checked={tagIds.includes(tag.id)}
              onchange={() => toggleTag(tag.id)}
            />
            <span>{tag.name}</span>
          </label>
        {/each}
        {#each adHocTagNames as tagName}
          <button class="check-pill checked pending-tag" type="button" title="Remove pending tag" onclick={() => removeAdHocTag(tagName)}>
            <span>{tagName}</span>
            <X size={13} aria-hidden="true" />
          </button>
        {/each}
      {/if}
    </div>
  </section>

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
            <span>{page.url}</span>
            <small>{page.page_type} &middot; {formatDate(page.captured_at ?? archive.captured_at ?? archive.created_at)}</small>
          </div>
          <button class="secondary-button" type="button" onclick={() => openArchive(page)}>Open</button>
        </article>
      {/each}
    {/if}
  </section>
</aside>
