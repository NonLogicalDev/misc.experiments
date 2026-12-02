<script lang="ts">
  import { onMount } from "svelte";
  import ArchivesView from "./components/ArchivesView.svelte";
  import DashboardView from "./components/DashboardView.svelte";
  import DetailsPanel from "./components/DetailsPanel.svelte";
  import FilterBuilder from "./components/FilterBuilder.svelte";
  import PageIndex from "./components/PageIndex.svelte";
  import ReplayView from "./components/ReplayView.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import {
    createTag,
    deleteArchive,
    deleteTag,
    getArchive,
    listArchivePages,
    listArchives,
    listTags,
    updateArchiveTags,
    uploadArchive
  } from "./lib/api";
  import {
    activeFilterLabel,
    archiveMatchesCurrentFilters,
    matchingPagesForArchive as findMatchingPagesForArchive,
    pageEntryMatchesCurrentFilters,
    type FilterContext
  } from "./lib/filter";
  import { replayTimestamp } from "./lib/format";
  import {
    ALL_TAGS,
    defaultOperatorForField,
    type FilterRule,
    type IndexedPage,
    type LibraryView,
    type PresentationMode,
    type Route
  } from "./lib/model";
  import type { ArchivePage, ArchiveRecord, TagRecord } from "./lib/types";

  let menuOpen = $state(false);
  let archives = $state<ArchiveRecord[]>([]);
  let tags = $state<TagRecord[]>([]);
  let activeArchive = $state<ArchiveRecord | null>(null);
  let detailsArchive = $state<ArchiveRecord | null>(null);
  let detailsPages = $state<ArchivePage[]>([]);
  let indexedPages = $state<IndexedPage[]>([]);
  let loading = $state(true);
  let uploading = $state(false);
  let uploadProgress = $state<number | null>(null);
  let uploadMessage = $state("");
  let detailsLoading = $state(false);
  let tagsSaving = $state(false);
  let pagesLoading = $state(false);
  let dragging = $state(false);
  let error = $state("");
  let search = $state("");
  let filterOpen = $state(false);
  let filterRules = $state<FilterRule[]>([]);
  let newTagName = $state("");
  let selectedTagId = $state(ALL_TAGS);
  let detailsTagIds = $state<string[]>([]);
  let detailsAdHocTagNames = $state<string[]>([]);
  let detailsNewTagName = $state("");
  let pagesLoadedFor = $state("");
  let archivePresentationMode = $state<PresentationMode>("cards");
  let pagePresentationMode = $state<PresentationMode>("cards");
  let view = $state<LibraryView>(parseView(window.location.hash));
  let route = $state<Route>(parseRoute(window.location.pathname, window.location.search));

  let isReplay = $derived(route.kind === "replay");
  let replayUrl = $derived(
    route.kind === "replay" ? (route.url ?? activeArchive?.original_url ?? undefined) : undefined
  );
  let replayTs = $derived(
    route.kind === "replay"
      ? replayTimestamp(route.ts ?? activeArchive?.captured_at ?? null)
      : undefined
  );
  let filterContext: FilterContext = $derived({
    search,
    selectedTagId,
    tags,
    filterRules,
    indexedPages
  });
  let filteredArchives = $derived(
    archives.filter((archive) => archiveMatchesCurrentFilters(archive, filterContext))
  );
  let recentArchives = $derived(filteredArchives.slice(0, 8));
  let filteredPages = $derived(
    indexedPages.filter((entry) => pageEntryMatchesCurrentFilters(entry, filterContext))
  );
  let totalPages = $derived(archives.reduce((sum, archive) => sum + archive.page_count, 0));
  let viewTitle = $derived(
    view === "dashboard" ? "Dashboard" : view === "archives" ? "Archives" : "Pages"
  );
  let viewSubtitle = $derived(
    view === "dashboard"
      ? "A brief overview of your library"
      : view === "archives"
        ? "All uploaded WACZ snapshots"
        : "Standalone routes found inside archives"
  );
  let filterLabel = $derived(activeFilterLabel(search, selectedTagId, tags, filterRules));
  let activeFilterCount = $derived(
    filterRules.length + (search.trim() ? 1 : 0) + (selectedTagId === ALL_TAGS ? 0 : 1)
  );
  let currentPresentationMode = $derived(
    view === "pages" ? pagePresentationMode : archivePresentationMode
  );

  onMount(() => {
    window.addEventListener("popstate", handleRoute);
    window.addEventListener("hashchange", handleViewChange);
    handleRoute();
    return () => {
      window.removeEventListener("popstate", handleRoute);
      window.removeEventListener("hashchange", handleViewChange);
    };
  });

  async function handleRoute() {
    route = parseRoute(window.location.pathname, window.location.search);
    error = "";
    if (route.kind === "replay") {
      loading = true;
      try {
        activeArchive = await getArchive(route.id);
      } catch (err) {
        error = errorMessage(err);
      } finally {
        loading = false;
      }
      return;
    }

    view = parseView(window.location.hash);
    activeArchive = null;
    await refreshArchives();
    await loadIndexedPages();
  }

  function handleViewChange() {
    view = parseView(window.location.hash);
    if (view === "pages") {
      void loadIndexedPages();
    }
  }

  async function refreshArchives() {
    loading = true;
    try {
      const [archiveRows, tagRows] = await Promise.all([listArchives(), listTags()]);
      archives = archiveRows;
      tags = tagRows;
      pagesLoadedFor = "";
    } catch (err) {
      error = errorMessage(err);
    } finally {
      loading = false;
    }
  }

  async function refreshTagMetadata() {
    const tagRows = await listTags();
    tags = tagRows;
  }

  async function refreshCurrentView() {
    await refreshArchives();
    await loadIndexedPages(true);
  }

  async function loadIndexedPages(force = false) {
    const signature = archivesSignature();
    if (pagesLoading || (!force && pagesLoadedFor === signature)) {
      return;
    }

    pagesLoading = true;
    error = "";
    try {
      const pageGroups = await Promise.all(
        archives.map(async (archive) => {
          const pages = await listArchivePages(archive.id);
          return pages.map((page) => ({ archive, page }));
        })
      );
      indexedPages = ([] as IndexedPage[]).concat(...pageGroups);
      pagesLoadedFor = signature;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      pagesLoading = false;
    }
  }

  async function chooseFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      await addFile(file);
      input.value = "";
    }
  }

  async function dropFile(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      await addFile(file);
    }
  }

  async function addFile(file: File) {
    if (uploading) return;
    uploading = true;
    uploadProgress = 0;
    uploadMessage = "";
    error = "";
    try {
      const archive = await uploadArchive(file, (percent) => (uploadProgress = percent));
      uploadMessage = `Uploaded ${file.name}`;
      archives = [archive, ...archives.filter((item) => item.id !== archive.id)];
      pagesLoadedFor = "";
      await refreshTagMetadata();
      if (view === "pages") {
        void loadIndexedPages(true);
      }
    } catch (err) {
      error = errorMessage(err);
    } finally {
      uploading = false;
    }
  }

  async function removeArchive(archive: ArchiveRecord) {
    const confirmed = window.confirm(`Delete ${archive.title}? The WACZ file will be removed from disk.`);
    if (!confirmed) {
      return;
    }

    try {
      await deleteArchive(archive.id);
      archives = archives.filter((item) => item.id !== archive.id);
      indexedPages = indexedPages.filter((entry) => entry.archive.id !== archive.id);
      pagesLoadedFor = "";
      if (detailsArchive?.id === archive.id) {
        closeDetails();
      }
      await refreshTagMetadata();
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function createTagFromInput(event: SubmitEvent) {
    event.preventDefault();
    const name = newTagName.trim();
    if (!name) {
      return;
    }

    try {
      const tag = await createTag(name);
      tags = upsertById(tags, tag).sort(byName);
      newTagName = "";
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function removeTag(tag: TagRecord) {
    const confirmed = window.confirm(`Delete tag ${tag.name}? It will be removed from all archives.`);
    if (!confirmed) {
      return;
    }

    try {
      await deleteTag(tag.id);
      tags = tags.filter((item) => item.id !== tag.id);
      archives = archives.map((archive) => ({
        ...archive,
        tags: archive.tags.filter((item) => item.id !== tag.id)
      }));
      indexedPages = indexedPages.map((entry) => ({
        ...entry,
        archive: {
          ...entry.archive,
          tags: entry.archive.tags.filter((item) => item.id !== tag.id)
        }
      }));
      detailsTagIds = detailsTagIds.filter((id) => id !== tag.id);
      if (selectedTagId === tag.id) {
        selectedTagId = ALL_TAGS;
      }
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function openDetails(archive: ArchiveRecord) {
    detailsArchive = archive;
    detailsTagIds = archive.tags.map((tag) => tag.id);
    detailsAdHocTagNames = [];
    detailsNewTagName = "";
    detailsPages = [];
    detailsLoading = true;
    error = "";

    try {
      detailsPages = await listArchivePages(archive.id);
    } catch (err) {
      error = errorMessage(err);
    } finally {
      detailsLoading = false;
    }
  }

  async function saveArchiveTags() {
    if (!detailsArchive) {
      return;
    }

    tagsSaving = true;
    error = "";
    try {
      const updated = await updateArchiveTags(detailsArchive.id, {
        tag_ids: detailsTagIds,
        tag_names: detailsAdHocTagNames
      });
      applyArchiveUpdate(updated);
      await refreshTagMetadata();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      tagsSaving = false;
    }
  }

  function allowDrop(event: DragEvent) {
    event.preventDefault();
    dragging = true;
  }

  function closeDetails() {
    detailsArchive = null;
    detailsPages = [];
    detailsTagIds = [];
    detailsAdHocTagNames = [];
    detailsNewTagName = "";
    detailsLoading = false;
    tagsSaving = false;
  }

  function setView(nextView: LibraryView) {
    menuOpen = false;
    view = nextView;
    const nextUrl = nextView === "dashboard" ? "/" : `/#${nextView}`;
    history.pushState({}, "", nextUrl);
    if (nextView === "pages") {
      void loadIndexedPages();
    }
  }

  function setTagFilter(tagId: string) {
    selectedTagId = tagId;
    setView("archives");
  }

  function setPresentationMode(mode: PresentationMode) {
    if (view === "pages") {
      pagePresentationMode = mode;
      return;
    }
    archivePresentationMode = mode;
  }

  function clearFilters() {
    search = "";
    selectedTagId = ALL_TAGS;
    filterRules = [];
    filterOpen = false;
  }

  function addFilterRule() {
    filterRules = [
      ...filterRules,
      {
        id: crypto.randomUUID(),
        field: "name",
        operator: "contains",
        value: "",
        value2: ""
      }
    ];
    filterOpen = true;
  }

  function removeFilterRule(id: string) {
    filterRules = filterRules.filter((rule) => rule.id !== id);
  }

  function updateFilterRule(id: string, patch: Partial<FilterRule>) {
    filterRules = filterRules.map((rule) => {
      if (rule.id !== id) {
        return rule;
      }
      const next = { ...rule, ...patch };
      if (patch.field && patch.field !== rule.field) {
        next.operator = defaultOperatorForField(patch.field);
        next.value = "";
        next.value2 = "";
      }
      if (patch.operator && patch.operator !== rule.operator) {
        next.value2 = patch.operator === "between" ? next.value2 : "";
      }
      return next;
    });
  }

  function openArchive(archive: ArchiveRecord, page?: ArchivePage) {
    const params = new URLSearchParams();
    if (page?.url) {
      params.set("url", page.url);
    }
    if (page?.captured_at) {
      params.set("ts", page.captured_at);
    }

    const query = params.toString();
    history.pushState({}, "", `/archives/${archive.id}${query ? `?${query}` : ""}`);
    closeDetails();
    void handleRoute();
  }

  function openIndexedPage(entry: IndexedPage) {
    openArchive(entry.archive, entry.page);
  }

  function openDetailsArchive(page?: ArchivePage) {
    if (detailsArchive) {
      openArchive(detailsArchive, page);
    }
  }

  function goHome() {
    history.pushState({}, "", "/");
    void handleRoute();
  }

  function toggleDetailsTag(tagId: string) {
    detailsTagIds = detailsTagIds.includes(tagId)
      ? detailsTagIds.filter((id) => id !== tagId)
      : [...detailsTagIds, tagId];
  }

  function addDetailsAdHocTag(event: SubmitEvent) {
    event.preventDefault();
    const name = detailsNewTagName.trim();
    if (!name) {
      return;
    }

    const existingTag = tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
    if (existingTag) {
      if (!detailsTagIds.includes(existingTag.id)) {
        detailsTagIds = [...detailsTagIds, existingTag.id];
      }
    } else if (!detailsAdHocTagNames.some((tagName) => tagName.toLowerCase() === name.toLowerCase())) {
      detailsAdHocTagNames = [...detailsAdHocTagNames, name];
    }
    detailsNewTagName = "";
  }

  function removeDetailsAdHocTag(name: string) {
    detailsAdHocTagNames = detailsAdHocTagNames.filter((tagName) => tagName !== name);
  }

  function applyArchiveUpdate(updated: ArchiveRecord) {
    archives = archives.map((archive) => (archive.id === updated.id ? updated : archive));
    indexedPages = indexedPages.map((entry) =>
      entry.archive.id === updated.id ? { ...entry, archive: updated } : entry
    );
    if (detailsArchive?.id === updated.id) {
      detailsArchive = updated;
      detailsTagIds = updated.tags.map((tag) => tag.id);
      detailsAdHocTagNames = [];
      detailsNewTagName = "";
    }
  }

  function parseRoute(pathname: string, query: string): Route {
    const match = pathname.match(/^\/archives\/([^/]+)$/);
    if (!match) {
      return { kind: "library" };
    }

    const params = new URLSearchParams(query);
    return {
      kind: "replay",
      id: match[1],
      url: params.get("url") ?? undefined,
      ts: params.get("ts") ?? undefined
    };
  }

  function parseView(hash: string): LibraryView {
    if (hash === "#archives" || hash === "#pages") {
      return hash.slice(1) as LibraryView;
    }
    return "dashboard";
  }

  function archivesSignature() {
    return archives.map((archive) => `${archive.id}:${archive.page_count}`).join("|");
  }

  function matchingPagesForArchive(archive: ArchiveRecord) {
    return findMatchingPagesForArchive(archive, filterContext);
  }

  function upsertById<T extends { id: string }>(items: T[], item: T) {
    return [item, ...items.filter((existing) => existing.id !== item.id)];
  }

  function byName<T extends { name: string }>(left: T, right: T) {
    return left.name.localeCompare(right.name);
  }

  function errorMessage(err: unknown) {
    return err instanceof Error ? err.message : "Unexpected error";
  }

</script>

{#if isReplay}
  <ReplayView {activeArchive} {loading} {error} {replayUrl} {replayTs} {goHome} />
{:else}
  <main class="app-shell">
    {#if menuOpen}
      <button class="sidebar-backdrop" type="button" aria-label="Close navigation" onclick={() => (menuOpen = false)}></button>
    {/if}
    <Sidebar
      bind:menuOpen
      {view}
      {tags}
      {uploading}
      bind:dragging
      bind:newTagName
      {selectedTagId}
      {setView}
      {setTagFilter}
      {allowDrop}
      {dropFile}
      {createTagFromInput}
      {removeTag}
    />

    <section class="content-shell">
      <header class="command-bar">
        <button class="mobile-menu-button" type="button" aria-label="Open navigation" aria-expanded={menuOpen} onclick={() => (menuOpen = true)}>☰</button>
        <span class="mobile-brand">Web Museum</span>
        <label class="search-box">
          <span>Search</span>
          <input bind:value={search} type="search" placeholder={view === "pages" ? "Search pages" : "Search archives"} />
        </label>
        <div class="top-actions">
          <button class:active={filterOpen} class="secondary-button" type="button" onclick={() => (filterOpen = !filterOpen)}>
            Filter{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}
          </button>
          {#if activeFilterCount > 0}
            <button class="secondary-button" type="button" onclick={clearFilters}>Clear Filters</button>
          {/if}
          <a class="secondary-button" href="/dev-ca.pem" download="web-library-dev-ca.pem">Download CA</a>
          <label class="primary-button">
            <input type="file" accept=".wacz,application/wacz,application/zip" disabled={uploading} onchange={chooseFile} />
            {uploading ? "Uploading..." : "+ Upload"}
          </label>
        </div>
      </header>

      {#if uploading}
        <section class="upload-progress" aria-label="Archive upload progress">
          <div role="status">{uploadProgress === 100 ? "Processing archive…" : uploadProgress === null ? "Uploading archive…" : `Uploading archive · ${uploadProgress}%`}</div>
          {#if uploadProgress === null}
            <progress aria-label="Uploading archive"></progress>
          {:else}
            <progress aria-label="Uploading archive" value={uploadProgress} max="100"></progress>
          {/if}
        </section>
      {:else if uploadMessage}
        <div class="upload-success" role="status">{uploadMessage}</div>
      {/if}

      <FilterBuilder
        bind:filterOpen
        {filterRules}
        {tags}
        {addFilterRule}
        {removeFilterRule}
        {updateFilterRule}
      />

      <div class="page-heading">
        <div>
          <p class="eyebrow">{viewTitle}</p>
          <h1>{view === "dashboard" ? "Snapshots" : viewTitle}</h1>
          <span>{viewSubtitle}{filterLabel ? ` · Filtered by ${filterLabel}` : ""}</span>
        </div>
        <div class="page-heading-actions">
          {#if view !== "dashboard"}
            <div class="view-toggle" aria-label="Presentation mode">
              <button
                class:active={currentPresentationMode === "cards"}
                type="button"
                onclick={() => setPresentationMode("cards")}
              >
                {view === "pages" ? "Rows" : "Cards"}
              </button>
              <button
                class:active={currentPresentationMode === "table"}
                type="button"
                onclick={() => setPresentationMode("table")}
              >
                Table
              </button>
            </div>
          {/if}
          <button class="icon-button" type="button" title="Refresh" onclick={refreshCurrentView}>↻</button>
        </div>
      </div>

      {#if error}
        <section class="notice error">{error}</section>
      {/if}

      {#if view === "dashboard"}
        <DashboardView
          {loading}
          archivesLength={archives.length}
          {totalPages}
          tagsLength={tags.length}
          {recentArchives}
          {matchingPagesForArchive}
          {openArchive}
          {openIndexedPage}
          {openDetails}
          {removeArchive}
        />
      {:else if view === "archives"}
        <ArchivesView
          {loading}
          archivesLength={archives.length}
          presentationMode={archivePresentationMode}
          {filteredArchives}
          {matchingPagesForArchive}
          {openArchive}
          {openIndexedPage}
          {openDetails}
          {removeArchive}
        />
      {:else}
        <PageIndex
          {loading}
          {pagesLoading}
          archivesLength={archives.length}
          indexedPagesLength={indexedPages.length}
          presentationMode={pagePresentationMode}
          {filteredPages}
          {openDetails}
          {openIndexedPage}
        />
      {/if}
    </section>

    {#if detailsArchive}
      <DetailsPanel
        archive={detailsArchive}
        pages={detailsPages}
        {tags}
        loading={detailsLoading}
        {tagsSaving}
        tagIds={detailsTagIds}
        adHocTagNames={detailsAdHocTagNames}
        bind:newTagName={detailsNewTagName}
        {closeDetails}
        openArchive={openDetailsArchive}
        saveTags={saveArchiveTags}
        addAdHocTag={addDetailsAdHocTag}
        toggleTag={toggleDetailsTag}
        removeAdHocTag={removeDetailsAdHocTag}
      />
    {/if}
  </main>
{/if}
