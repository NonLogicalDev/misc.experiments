<script lang="ts">
  import { ALL_TAGS, type LibraryView } from "../lib/model";
  import type { TagRecord } from "../lib/types";

  let tagsOpen = $state(false);

  let {
    menuOpen = $bindable(false),
    view,
    tags,
    uploading,
    dragging = $bindable(false),
    newTagName = $bindable(""),
    selectedTagId,
    setView,
    setTagFilter,
    allowDrop,
    dropFile,
    createTagFromInput,
    removeTag
  }: {
    menuOpen: boolean;
    view: LibraryView;
    tags: TagRecord[];
    uploading: boolean;
    dragging: boolean;
    newTagName: string;
    selectedTagId: string;
    setView: (view: LibraryView) => void;
    setTagFilter: (tagId: string) => void;
    allowDrop: (event: DragEvent) => void;
    dropFile: (event: DragEvent) => void;
    createTagFromInput: (event: SubmitEvent) => void;
    removeTag: (tag: TagRecord) => void;
  } = $props();
</script>

<aside class:open={menuOpen} class="sidebar">
  <div class="brand">
    <span class="brand-mark" aria-hidden="true">WM</span>
    <span>Web Museum</span>
    <button class="sidebar-close" type="button" aria-label="Close navigation" onclick={() => (menuOpen = false)}>×</button>
  </div>

  <nav class="nav-grid" aria-label="Library navigation">
    <button class:active={view === "dashboard"} class="nav-card" type="button" onclick={() => setView("dashboard")}>
      <span class="nav-label">Dashboard</span>
    </button>
    <button class:active={view === "archives"} class="nav-card" type="button" onclick={() => setView("archives")}>
      <span class="nav-label">Archives</span>
    </button>
    <button class:active={view === "pages"} class="nav-card" type="button" onclick={() => setView("pages")}>
      <span class="nav-label">Pages</span>
    </button>
  </nav>

  <section class="sidebar-section">
    <button
      class:dragging
      class="upload-drop"
      type="button"
      ondragover={allowDrop}
      ondragleave={() => (dragging = false)}
      ondrop={dropFile}
    >
      <span>Drop WACZ</span>
      <small>{uploading ? "Uploading..." : "or use Upload"}</small>
    </button>
  </section>

  <section class="sidebar-section tags-section">
    <button class="tag-toggle" type="button" aria-expanded={tagsOpen} onclick={() => (tagsOpen = !tagsOpen)}>
      <span>Tags</span><span>{tags.length}</span><span aria-hidden="true">{tagsOpen ? "−" : "+"}</span>
    </button>
    <div class:open={tagsOpen} class="tag-content">
      <div class="section-heading"><span>Tags</span><span>{tags.length}</span></div>
    <form class="quick-create" onsubmit={createTagFromInput}>
      <input bind:value={newTagName} type="text" placeholder="New tag" />
      <button type="submit">+</button>
    </form>
    <button
      class:active={selectedTagId === ALL_TAGS}
      class="filter-row"
      type="button"
      onclick={() => setTagFilter(ALL_TAGS)}
    >
      <span class="tag-symbol">#</span>
      <span>All Tags</span>
      <span class="tag-count">{tags.length}</span>
      <span class="tag-action-spacer" aria-hidden="true"></span>
    </button>
    {#if tags.length === 0}
      <p class="sidebar-muted">No tags yet...</p>
    {:else}
      {#each tags as tag}
        <div class:active={selectedTagId === tag.id} class="managed-filter-row">
          <button type="button" onclick={() => setTagFilter(tag.id)}>
            <span class="tag-symbol">#</span>
            <span>{tag.name}</span>
            <span class="tag-count">{tag.archive_count}</span>
          </button>
          <button class="tiny-danger" type="button" title="Delete tag" onclick={() => removeTag(tag)}>×</button>
        </div>
      {/each}
    {/if}
    </div>
  </section>
</aside>
