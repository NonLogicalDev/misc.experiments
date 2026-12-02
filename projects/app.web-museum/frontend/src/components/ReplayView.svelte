<script lang="ts">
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
</script>

<main class="replay-shell">
  <header class="replay-bar">
    <button class="icon-button" type="button" title="Back to library" onclick={goHome}>&larr;</button>
    <div class="replay-title">
      <strong>{activeArchive?.title ?? "Archive"}</strong>
      <span>{replayUrl ?? activeArchive?.source_filename ?? ""}</span>
    </div>
    <div class="top-actions">
      <a class="secondary-button" href="/dev-ca.pem" download="web-library-dev-ca.pem">Download CA</a>
      {#if activeArchive}
        <a class="secondary-button" href={`/api/archives/${activeArchive.id}/file`} download={activeArchive.source_filename}>Download</a>
      {/if}
    </div>
  </header>

  {#if error}
    <section class="notice error">{error}</section>
  {:else if loading || !activeArchive}
    <section class="notice">Loading archive...</section>
  {:else}
    <section class="replay-frame">
      <replay-web-page
        source={`/api/archives/${activeArchive.id}/file`}
        replayBase="/replay-web-page/"
        url={replayUrl}
        ts={replayTs}
        embed="replay-with-info"
      ></replay-web-page>
    </section>
  {/if}
</main>
