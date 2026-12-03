<script lang="ts">
  import { Archive, BookOpen, Check, Folder, LayoutDashboard, Pencil, Plus, Tag, Trash2, X } from "@lucide/svelte";
  import { ALL_COLLECTIONS, ALL_TAGS, type LibraryView } from "../lib/model";
  import type { CollectionRecord, TagRecord } from "../lib/types";

  let creatingTag = $state(false);
  let creatingCollection = $state(false);
  let newCollectionName = $state("");
  let editingCollectionId = $state("");
  let editingCollectionName = $state("");

  let {
    menuOpen,
    backgroundInert,
    view,
    tags,
    collections,
    collectionError,
    uploading,
    dragging = $bindable(false),
    newTagName = $bindable(""),
    selectedTagId,
    selectedCollectionId,
    setView,
    setTagFilter,
    setCollectionFilter,
    allowDrop,
    dropFile,
    createTagFromInput,
    removeTag,
    createCollectionFromInput,
    renameCollectionInSidebar,
    removeCollection,
    closeMenu
  }: {
    menuOpen: boolean;
    backgroundInert: boolean;
    view: LibraryView;
    tags: TagRecord[];
    collections: CollectionRecord[];
    collectionError: string;
    uploading: boolean;
    dragging: boolean;
    newTagName: string;
    selectedTagId: string;
    selectedCollectionId: string;
    setView: (view: LibraryView) => void;
    setTagFilter: (tagId: string) => void;
    setCollectionFilter: (collectionId: string) => void;
    allowDrop: (event: DragEvent) => void;
    dropFile: (event: DragEvent) => void;
    createTagFromInput: (event: SubmitEvent) => void;
    removeTag: (tag: TagRecord) => void;
    createCollectionFromInput: (name: string) => Promise<boolean>;
    renameCollectionInSidebar: (collection: CollectionRecord, name: string) => Promise<boolean>;
    removeCollection: (collection: CollectionRecord) => void;
    closeMenu: () => void;
  } = $props();

  async function submitCollection(event: SubmitEvent) {
    event.preventDefault();
    if (await createCollectionFromInput(newCollectionName)) {
      newCollectionName = "";
      creatingCollection = false;
    }
  }

  async function submitRename(event: SubmitEvent, collection: CollectionRecord) {
    event.preventDefault();
    if (await renameCollectionInSidebar(collection, editingCollectionName)) {
      editingCollectionId = "";
    }
  }
</script>

<aside class:open={menuOpen} class="sidebar" inert={backgroundInert} role={menuOpen ? "dialog" : undefined} aria-modal={menuOpen ? "true" : undefined} aria-label={menuOpen ? "Library navigation" : undefined}>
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

  <section class="sidebar-section collections-section" aria-label="Collections">
    <div class="sidebar-section-heading">
      <span>Collections <span class="section-count">{collections.length}</span></span>
      <button class="tag-create-toggle control-icon" type="button" aria-label={creatingCollection ? "Cancel new collection" : "Create collection"} aria-expanded={creatingCollection} onclick={() => (creatingCollection = !creatingCollection)}>
        {#if creatingCollection}<X size={16} aria-hidden="true" />{:else}<Plus size={16} aria-hidden="true" />{/if}
      </button>
    </div>
    {#if collectionError}<p class="collection-error" role="alert">{collectionError}</p>{/if}
    {#if creatingCollection}
      <form class="quick-create" onsubmit={submitCollection}>
        <input bind:value={newCollectionName} type="text" placeholder="Collection name" aria-label="New collection name" />
        <button type="submit" aria-label="Add collection"><Plus size={17} aria-hidden="true" /></button>
      </form>
    {/if}
    <div class="tag-list">
      <button class:active={selectedCollectionId === ALL_COLLECTIONS} aria-pressed={selectedCollectionId === ALL_COLLECTIONS} class="filter-row" type="button" onclick={() => setCollectionFilter(ALL_COLLECTIONS)}>
        <Folder size={16} aria-hidden="true" /><span>All collections</span><span class="tag-count">{collections.length}</span>
      </button>
      {#each collections as collection (collection.id)}
        {#if editingCollectionId === collection.id}
          <form class="quick-create collection-rename" onsubmit={(event) => submitRename(event, collection)}>
            <input bind:value={editingCollectionName} type="text" aria-label={`Rename collection ${collection.name}`} />
            <button type="submit" aria-label="Save collection name"><Check size={16} aria-hidden="true" /></button>
            <button type="button" aria-label="Cancel renaming" onclick={() => (editingCollectionId = "")}><X size={16} aria-hidden="true" /></button>
          </form>
        {:else}
          <div class:active={selectedCollectionId === collection.id} class="collection-filter-row">
            <button class="filter-row" type="button" aria-pressed={selectedCollectionId === collection.id} onclick={() => setCollectionFilter(collection.id)}>
              <Folder size={16} aria-hidden="true" /><span>{collection.name}</span><span class="tag-count">{collection.archive_count}</span>
            </button>
            <div class="collection-actions">
              <button type="button" aria-label={`Rename collection ${collection.name}`} title="Rename collection" onclick={() => { editingCollectionId = collection.id; editingCollectionName = collection.name; }}><Pencil size={15} aria-hidden="true" /></button>
              <button class="danger" type="button" aria-label={`Delete collection ${collection.name}`} title="Delete collection" onclick={() => removeCollection(collection)}><Trash2 size={15} aria-hidden="true" /></button>
            </div>
          </div>
        {/if}
      {/each}
    </div>
  </section>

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
    <div class:dragging class="upload-drop" role="region" aria-label="Drop an archive" ondragover={allowDrop} ondragleave={() => (dragging = false)} ondrop={dropFile}>
      <span>{uploading ? "Uploading archive…" : "Drop an archive here"}</span><small>WACZ, WARC, or HTML</small>
    </div>
  </section>
</aside>
