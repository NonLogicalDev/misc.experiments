<script lang="ts">
  import { ArrowLeft, Download } from "@lucide/svelte";
  import type { ArchiveRecord } from "../lib/types";

  let {
    activeArchive,
    loading,
    error,
    replayUrl,
    replayTs,
    goHome
  }: {
    activeArchive: ArchiveRecord | null;
    loading: boolean;
    error: string;
    replayUrl: string | undefined;
    replayTs: string | undefined;
    goHome: () => void;
  } = $props();

  let replaySource = $derived.by(() => {
    if (!activeArchive) return "";
    const base = `/api/archives/${encodeURIComponent(activeArchive.id)}`;
    if (activeArchive.format === "warc" || activeArchive.format === "warc.gz") {
      return `${base}/replay.${activeArchive.format}`;
    }
    return `${base}/file`;
  });
</script>

<main class="replay-shell">
  <header class="replay-bar">
    <button class="icon-button" type="button" aria-label="Back to library" title="Back to library" onclick={goHome}><ArrowLeft size={17} aria-hidden="true" /></button>
    <div class="replay-title">
      <strong>{activeArchive?.title ?? "Archive"}</strong>
      <span>{replayUrl ?? activeArchive?.source_filename ?? ""}</span>
    </div>
    <div class="top-actions">
      <a class="secondary-button" href="/dev-ca.pem" download="web-library-dev-ca.pem">Download CA</a>
      {#if activeArchive}
        <a class="secondary-button" href={`/api/archives/${activeArchive.id}/file`} download={activeArchive.source_filename}><Download size={15} aria-hidden="true" /> Download</a>
      {/if}
    </div>
  </header>

  {#if error}
    <section class="notice error">{error}</section>
  {:else if loading || !activeArchive}
    <section class="notice">Loading archive...</section>
  {:else}
    <section class="replay-frame">
      {#if activeArchive.format === "html"}
        <iframe
          class="single-page-replay"
          title={`Archived page: ${activeArchive.title}`}
          src={`/api/archives/${encodeURIComponent(activeArchive.id)}/content`}
          sandbox=""
          referrerpolicy="no-referrer"
        ></iframe>
      {:else}
        <replay-web-page
          source={replaySource}
          replayBase="/replay-web-page/"
          url={replayUrl}
          ts={replayTs}
          embed="replayonly"
        ></replay-web-page>
      {/if}
    </section>
  {/if}
</main>
