<script lang="ts">
  import { onMount } from "svelte";
  import { Button as UiButton } from "@ui-sdk/svelte/button";
  import { Grid2X2, List, Menu, Moon, RotateCw, Search, SlidersHorizontal, Sun, Upload, X } from "@lucide/svelte";
  import ArchivesView from "./components/ArchivesView.svelte";
  import DashboardView from "./components/DashboardView.svelte";
  import DetailsPanel from "./components/DetailsPanel.svelte";
  import FilterBuilder from "./components/FilterBuilder.svelte";
  import PageIndex from "./components/PageIndex.svelte";
  import ReplayView from "./components/ReplayView.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import {
    createTag,
    createCollection,
    deleteCollection,
    deleteArchive,
    deleteTag,
    getArchive,
    listArchivePages,
    listArchives,
    listCollections,
    listTags,
    renameCollection,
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
    ALL_COLLECTIONS,
    ALL_TAGS,
    defaultOperatorForField,
    isFilterRuleActive,
    type FilterRule,
    type IndexedPage,
    type LibraryView,
    type PresentationMode,
    type Route
  } from "./lib/model";
  import type { ArchivePage, ArchiveRecord, CollectionRecord, TagRecord } from "./lib/types";

  let menuOpen = $state(false);
  let archives = $state<ArchiveRecord[]>([]);
  let tags = $state<TagRecord[]>([]);
  let collections = $state<CollectionRecord[]>([]);
  let collectionError = $state("");
  let activeArchive = $state<ArchiveRecord | null>(null);
  let detailsArchive = $state<ArchiveRecord | null>(null);
  let detailsReturnFocus = $state<HTMLElement | null>(null);
  let detailsPages = $state<ArchivePage[]>([]);
  let indexedPages = $state<IndexedPage[]>([]);
  let loading = $state(true);
  let uploading = $state(false);
  let uploadProgress = $state<number | null>(null);
  let uploadMessage = $state("");
  let detailsLoading = $state(false);
  let pagesLoading = $state(false);
  let dragging = $state(false);
  let error = $state("");
  let search = $state("");
  let searchOpen = $state(false);
  let searchInput = $state<HTMLInputElement | undefined>(undefined);
  let searchTrigger = $state<HTMLButtonElement | undefined>(undefined);
  let menuTrigger = $state<HTMLButtonElement | undefined>(undefined);
  let searchSelection = $state(0);
  function showSearch() {
    if (menuOpen) closeMenu();
    searchOpen = true;
    searchSelection = 0;
    requestAnimationFrame(() => searchInput?.focus());
  }
  function closeSearch() {
    searchOpen = false;
    requestAnimationFrame(() => searchTrigger?.focus());
  }
  function openMenu() {
    menuOpen = true;
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".sidebar-close")?.focus());
  }
  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    requestAnimationFrame(() => menuTrigger?.focus());
  }
  function handleSearchKeys(event: KeyboardEvent) {
    if (detailsArchive) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") event.preventDefault();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); showSearch(); }
    else if (event.key === "Escape" && searchOpen) { event.preventDefault(); closeSearch(); }
    else if (event.key === "Escape" && menuOpen) { event.preventDefault(); closeMenu(); }
    else if (searchOpen && (event.key === "ArrowDown" || event.key === "ArrowUp") && searchResults.length) {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      searchSelection = (searchSelection + offset + searchResults.length) % searchResults.length;
      document.getElementById(`search-result-${searchSelection}`)?.scrollIntoView({ block: "nearest" });
    } else if (searchOpen && event.key === "Enter" && document.activeElement === searchInput && searchResults.length) {
      event.preventDefault();
      openSearchResult(searchSelection);
    } else if ((menuOpen || searchOpen) && event.key === "Tab") {
      const container = searchOpen ? ".search-dialog" : ".sidebar";
      const items = Array.from(document.querySelectorAll<HTMLElement>(`${container} button:not([disabled]), ${container} input:not([disabled])`)).filter((item) => item.getClientRects().length);
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }
  let filterOpen = $state(false);
  let filterRules = $state<FilterRule[]>([]);
  let newTagName = $state("");
  let selectedTagId = $state(ALL_TAGS);
  let selectedCollectionId = $state(ALL_COLLECTIONS);
  let pagesLoadedFor = $state("");
  let archivePresentationMode = $state<PresentationMode>(localStorage.getItem("museum.archiveView") === "table" ? "table" : "cards");
  let theme = $state<"light" | "dark">(localStorage.getItem("museum.theme") === "light" ? "light" : "dark");

  function toggleTheme() {
    theme = theme === "dark" ? "light" : "dark";
    localStorage.setItem("museum.theme", theme);
    document.documentElement.dataset.theme = theme;
  }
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
    selectedCollectionId,
    tags,
    collections,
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
  let searchResults = $derived(
    view === "pages"
      ? filteredPages.slice(0, 8).map((entry) => ({ kind: "page" as const, title: entry.page.title || entry.page.url || entry.archive.title, detail: entry.page.url || entry.archive.source_filename, entry }))
      : filteredArchives.slice(0, 8).map((archive) => ({ kind: "archive" as const, title: archive.title, detail: archive.original_url || archive.source_filename, archive }))
  );
  function openSearchResult(index: number) {
    const result = searchResults[index];
    if (!result) return;
    searchOpen = false;
    if (result.kind === "archive") openArchive(result.archive);
    else openIndexedPage(result.entry);
  }
  let totalPages = $derived(archives.reduce((sum, archive) => sum + archive.page_count, 0));
  let viewTitle = $derived(
    view === "dashboard" ? "Dashboard" : view === "archives" ? "Archives" : "Pages"
  );
  let viewSubtitle = $derived(
    view === "dashboard"
      ? "A brief overview of your library"
      : view === "archives"
        ? "All uploaded archives"
        : "Standalone routes found inside archives"
  );
  let filterLabel = $derived(activeFilterLabel(search, selectedTagId, tags, filterRules, selectedCollectionId, collections));
  let activeFilterCount = $derived(
    filterRules.filter(isFilterRuleActive).length + (search.trim() ? 1 : 0) + (selectedTagId === ALL_TAGS ? 0 : 1) + (selectedCollectionId === ALL_COLLECTIONS ? 0 : 1)
  );
  let currentPresentationMode = $derived(
    view === "pages" ? pagePresentationMode : archivePresentationMode
  );

  onMount(() => {
    document.documentElement.dataset.theme = theme;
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
      const [archiveRows, tagRows, collectionRows] = await Promise.all([listArchives(), listTags(), listCollections()]);
      archives = archiveRows;
      tags = tagRows;
      collections = collectionRows;
      pagesLoadedFor = "";
    } catch (err) {
      error = errorMessage(err);
    } finally {
      loading = false;
    }
  }

  async function refreshTaxonomyMetadata() {
    const [tagRows, collectionRows] = await Promise.all([listTags(), listCollections()]);
    tags = tagRows;
    collections = collectionRows;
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
      await refreshTaxonomyMetadata();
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
    const confirmed = window.confirm(`Delete ${archive.title}? The archive file will be removed from disk.`);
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
      await refreshTaxonomyMetadata();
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
      if (selectedTagId === tag.id) {
        selectedTagId = ALL_TAGS;
      }
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function createCollectionFromInput(rawName: string): Promise<boolean> {
    const name = rawName.trim();
    if (!name) {
      collectionError = "Enter a collection name.";
      return false;
    }
    try {
      collectionError = "";
      const collection = await createCollection(name);
      collections = upsertById(collections, collection).sort(byName);
      return true;
    } catch (err) {
      collectionError = errorMessage(err);
      return false;
    }
  }

  async function renameCollectionInSidebar(collection: CollectionRecord, rawName: string): Promise<boolean> {
    const name = rawName.trim();
    if (!name) {
      collectionError = "Enter a collection name.";
      return false;
    }
    try {
      collectionError = "";
      const updated = await renameCollection(collection.id, name);
      collections = upsertById(collections, updated).sort(byName);
      const rename = (archive: ArchiveRecord): ArchiveRecord => ({
        ...archive,
        collections: archive.collections.map((item) => item.id === updated.id ? { id: updated.id, name: updated.name } : item)
      });
      archives = archives.map(rename);
      indexedPages = indexedPages.map((entry) => ({ ...entry, archive: rename(entry.archive) }));
      if (detailsArchive) detailsArchive = rename(detailsArchive);
      return true;
    } catch (err) {
      collectionError = errorMessage(err);
      return false;
    }
  }

  async function removeCollection(collection: CollectionRecord) {
    if (!window.confirm(`Delete collection ${collection.name}? Its archives will stay in your library.`)) return;
    try {
      collectionError = "";
      await deleteCollection(collection.id);
      collections = collections.filter((item) => item.id !== collection.id);
      const unassign = (archive: ArchiveRecord): ArchiveRecord => ({
        ...archive,
        collections: archive.collections.filter((item) => item.id !== collection.id)
      });
      archives = archives.map(unassign);
      indexedPages = indexedPages.map((entry) => ({ ...entry, archive: unassign(entry.archive) }));
      if (detailsArchive) detailsArchive = unassign(detailsArchive);
      if (selectedCollectionId === collection.id) selectedCollectionId = ALL_COLLECTIONS;
    } catch (err) {
      collectionError = errorMessage(err);
    }
  }

  async function openDetails(archive: ArchiveRecord) {
    detailsReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    detailsArchive = archive;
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

  function allowDrop(event: DragEvent) {
    event.preventDefault();
    dragging = true;
  }

  function closeDetails() {
    detailsArchive = null;
    detailsPages = [];
    detailsLoading = false;
  }

  function setView(nextView: LibraryView) {
    closeMenu();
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

  function setCollectionFilter(collectionId: string) {
    selectedCollectionId = collectionId;
    setView("archives");
  }

  function setPresentationMode(mode: PresentationMode) {
    if (view === "pages") {
      pagePresentationMode = mode;
      return;
    }
    archivePresentationMode = mode;
    localStorage.setItem("museum.archiveView", mode);
  }

  function clearFilters() {
    search = "";
    selectedTagId = ALL_TAGS;
    selectedCollectionId = ALL_COLLECTIONS;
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

  function applyArchiveUpdate(updated: ArchiveRecord) {
    archives = archives.map((archive) => (archive.id === updated.id ? updated : archive));
    indexedPages = indexedPages.map((entry) =>
      entry.archive.id === updated.id ? { ...entry, archive: updated } : entry
    );
    if (detailsArchive?.id === updated.id) {
      detailsArchive = updated;
    }
  }

  async function onMetadataSaved(updated: ArchiveRecord) {
    applyArchiveUpdate(updated);
    try {
      await refreshTaxonomyMetadata();
    } catch (err) {
      error = errorMessage(err);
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

<svelte:window onkeydown={handleSearchKeys} />

{#if isReplay}
  <ReplayView {activeArchive} {loading} {error} {replayUrl} {replayTs} {goHome} />
{:else}
  <main class="app-shell">
    {#if menuOpen}
      <button class="sidebar-backdrop" type="button" tabindex="-1" aria-label="Close navigation" onclick={closeMenu}></button>
    {/if}
    <Sidebar
      {menuOpen}
      backgroundInert={!!detailsArchive}
      {view}
      {tags}
      {collections}
      {collectionError}
      {uploading}
      bind:dragging
      bind:newTagName
      {selectedTagId}
      {selectedCollectionId}
      {setView}
      {setTagFilter}
      {setCollectionFilter}
      {allowDrop}
      {dropFile}
      {createTagFromInput}
      {removeTag}
      {createCollectionFromInput}
      {renameCollectionInSidebar}
      {removeCollection}
      {closeMenu}
    />

    <section class="content-shell" inert={menuOpen || !!detailsArchive}>
      <header class="command-bar">
        <button bind:this={menuTrigger} class="mobile-menu-button control-icon" type="button" aria-label="Open navigation" aria-expanded={menuOpen} onclick={openMenu}><Menu size={19} aria-hidden="true" /></button>
        <span class="mobile-brand"><span class="wordmark-slashes" aria-hidden="true">//</span> Web Museum</span>
        <button bind:this={searchTrigger} class="search-launch" type="button" aria-label="Search library, shortcut Command or Control K" onclick={showSearch}><Search size={17} aria-hidden="true" /><span>{search || "Search your library"}</span><kbd>⌘ K</kbd></button>
        <div class="top-actions">
          <button class="theme-toggle control-icon" type="button" aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title={theme === "dark" ? "Light theme" : "Dark theme"} onclick={toggleTheme}>{#if theme === "dark"}<Sun size={18} aria-hidden="true" />{:else}<Moon size={18} aria-hidden="true" />{/if}</button>
          <a class="secondary-button" href="/dev-ca.pem" download="web-library-dev-ca.pem">Download CA</a>
          <label class="primary-button">
            <input type="file" aria-label="Upload WACZ, WARC, or HTML archive" accept=".wacz,.warc,.warc.gz,.html,.htm,application/wacz,application/warc,application/zip,application/gzip,text/html" disabled={uploading} onchange={chooseFile} />
            <Upload size={16} aria-hidden="true" /><span>{uploading ? "Uploading..." : "Upload"}</span>
          </label>
        </div>
      </header>

      {#if searchOpen}
        <div class="search-scrim" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) closeSearch(); }}>
          <div class="search-dialog" role="dialog" aria-modal="true" aria-label="Search library">
            <div class="search-dialog-row"><Search size={19} aria-hidden="true" /><label class="visually-hidden" for="museum-search">Search library</label><input id="museum-search" bind:this={searchInput} bind:value={search} oninput={() => (searchSelection = 0)} type="search" role="combobox" aria-expanded="true" aria-controls="search-results" aria-activedescendant={searchResults.length ? `search-result-${Math.min(searchSelection, searchResults.length - 1)}` : undefined} placeholder={view === "pages" ? "Search pages" : "Search archives"} /><UiButton class="search-close control-icon" type="button" aria-label="Close search" onclick={closeSearch}><X size={17} aria-hidden="true" /></UiButton></div>
            <div class="search-results-heading">{search.trim() ? "Results" : "Recent"}<span>{searchResults.length}</span></div>
            <div class="search-results" id="search-results" role="listbox" aria-label="Search results">
              {#each searchResults as result, index}
                <button id={`search-result-${index}`} class:active={index === searchSelection} type="button" role="option" aria-selected={index === searchSelection} onclick={() => openSearchResult(index)}>
                  <span class="search-result-title">{result.title}</span><span class="search-result-detail">{result.detail}</span>
                </button>
              {:else}
                <p class="search-empty">No results. Try another search.</p>
              {/each}
            </div>
            <div class="search-hint">Use ↑ ↓ to navigate <span>↵ to open</span><span>Esc to close</span></div>
          </div>
        </div>
      {/if}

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

      <div class="page-heading">
        <div>
          <p class="eyebrow">{viewTitle}</p>
          <h1>{view === "dashboard" ? "Snapshots" : viewTitle}</h1>
          <span>{viewSubtitle}{filterLabel ? ` · Filtered by ${filterLabel}` : ""}</span>
        </div>
        <div class="page-heading-actions">
          <button class:active={filterOpen} class="filter-trigger secondary-button" type="button" aria-label={activeFilterCount ? `Filter, ${activeFilterCount} active` : "Filter"} aria-expanded={filterOpen} onclick={() => (filterOpen = !filterOpen)}>
            <SlidersHorizontal size={16} aria-hidden="true" /><span>Filter</span>{#if activeFilterCount > 0}<span class="filter-count">{activeFilterCount}</span>{/if}
          </button>
            <div class="view-toggle" aria-label="Presentation mode">
              <button
                class:active={currentPresentationMode === "cards"}
                aria-pressed={currentPresentationMode === "cards"}
                aria-label={view === "pages" ? "Rows view" : "Card view"}
                title={view === "pages" ? "Rows view" : "Card view"}
                type="button"
                onclick={() => setPresentationMode("cards")}
              >
                <Grid2X2 size={16} aria-hidden="true" />
              </button>
              <button
                class:active={currentPresentationMode === "table"}
                aria-pressed={currentPresentationMode === "table"}
                aria-label={view === "pages" ? "Table view" : "List view"}
                title={view === "pages" ? "Table view" : "List view"}
                type="button"
                onclick={() => setPresentationMode("table")}
              >
                <List size={17} aria-hidden="true" />
              </button>
            </div>
          <button class="control-icon refresh-button" type="button" title="Refresh" aria-label="Refresh library" onclick={refreshCurrentView}><RotateCw size={16} aria-hidden="true" /></button>
        </div>
      </div>

      {#if activeFilterCount > 0}
        <div class="active-filters"><span>Filtering by {filterLabel}</span><button type="button" onclick={clearFilters}>Clear all</button></div>
      {/if}

      <FilterBuilder
        bind:filterOpen
        {filterRules}
        {tags}
        {addFilterRule}
        {removeFilterRule}
        {updateFilterRule}
      />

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
          presentationMode={archivePresentationMode}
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
        returnFocus={detailsReturnFocus}
        pages={detailsPages}
        {tags}
        {collections}
        loading={detailsLoading}
        {closeDetails}
        openArchive={openDetailsArchive}
        {onMetadataSaved}
      />
    {/if}
  </main>
{/if}
