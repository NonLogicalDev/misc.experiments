<script lang="ts">
  import { Archive, BookOpen, LayoutDashboard, Plus, Tag, Trash2, X } from "@lucide/svelte";
  import { ALL_TAGS, type LibraryView } from "../lib/model";
  import type { TagRecord } from "../lib/types";

  let creatingTag = $state(false);

  let {
    menuOpen,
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
    removeTag,
    closeMenu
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
    closeMenu: () => void;
  } = $props();
</script>

<aside class:open={menuOpen} class="sidebar" role={menuOpen ? "dialog" : undefined} aria-modal={menuOpen ? "true" : undefined} aria-label={menuOpen ? "Library navigation" : undefined}>
  <div class="brand">
    <span class="wordmark-slashes" aria-hidden="true">//</span>
    <span>Web Museum</span>
    <button class="sidebar-close control-icon" type="button" aria-label="Close navigation" onclick={closeMenu}><X size={18} aria-hidden="true" /></button>
  </div>

  <nav class="nav-grid" aria-label="Library navigation">
    <button class:active={view === "dashboard"} aria-current={view === "dashboard" ? "page" : undefined} class="nav-card" type="button" onclick={() => setView("dashboard")}>
      <LayoutDashboard size={17} aria-hidden="true" /><span class="nav-label">Dashboard</span>
    </button>
    <button class:active={view === "archives"} aria-current={view === "archives" ? "page" : undefined} class="nav-card" type="button" onclick={() => setView("archives")}>
      <Archive size={17} aria-hidden="true" /><span class="nav-label">Archives</span>
    </button>
    <button class:active={view === "pages"} aria-current={view === "pages" ? "page" : undefined} class="nav-card" type="button" onclick={() => setView("pages")}>
      <BookOpen size={17} aria-hidden="true" /><span class="nav-label">Pages</span>
    </button>
  </nav>

  <section class="sidebar-section tags-section" aria-label="Tags">
    <div class="sidebar-section-heading">
      <span>Tags <span class="section-count">{tags.length}</span></span>
      <button class="tag-create-toggle control-icon" type="button" aria-label={creatingTag ? "Cancel new tag" : "Create tag"} aria-expanded={creatingTag} onclick={() => (creatingTag = !creatingTag)}>
        {#if creatingTag}<X size={16} aria-hidden="true" />{:else}<Plus size={16} aria-hidden="true" />{/if}
      </button>
    </div>
    {#if creatingTag}
      <form class="quick-create" onsubmit={createTagFromInput}>
        <input bind:value={newTagName} type="text" placeholder="Tag name" aria-label="New tag name" />
        <button type="submit" aria-label="Add tag"><Plus size={17} aria-hidden="true" /></button>
      </form>
    {/if}
    <div class="tag-list">
      <button class:active={selectedTagId === ALL_TAGS} aria-pressed={selectedTagId === ALL_TAGS} class="filter-row" type="button" onclick={() => setTagFilter(ALL_TAGS)}>
        <Tag size={16} aria-hidden="true" /><span>All tags</span><span class="tag-count">{tags.length}</span>
      </button>
      {#each tags as tag}
        <div class:active={selectedTagId === tag.id} class="managed-filter-row">
          <button type="button" aria-pressed={selectedTagId === tag.id} onclick={() => setTagFilter(tag.id)}>
            <span class="tag-dot" aria-hidden="true"></span><span>{tag.name}</span><span class="tag-count">{tag.archive_count}</span>
          </button>
          <button class="tiny-danger" type="button" aria-label={`Delete tag ${tag.name}`} title="Delete tag" onclick={() => removeTag(tag)}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      {/each}
    </div>
  </section>

  <section class="sidebar-section sidebar-drop-zone">
    <div class:dragging class="upload-drop" role="region" aria-label="Drop a WACZ archive" ondragover={allowDrop} ondragleave={() => (dragging = false)} ondrop={dropFile}>
      <span>{uploading ? "Uploading archive…" : "Drop a WACZ here"}</span><small>or use Upload</small>
    </div>
  </section>
</aside>
