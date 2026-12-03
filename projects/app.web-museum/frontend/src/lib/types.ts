export type ArchiveRecord = {
  id: string;
  format: "wacz" | "warc" | "warc.gz" | "html";
  title: string;
  original_title: string | null;
  original_url: string | null;
  captured_at: string | null;
  created_at: string;
  source_filename: string;
  file_name: string;
  size_bytes: number;
  sha256: string;
  page_count: number;
  tags: TagSummary[];
  summary: string;
  collections: CollectionSummary[];
};

export type ArchivePage = {
  ordinal: number;
  url: string;
  title: string | null;
  captured_at: string | null;
  page_type: string;
};

export type TagRecord = {
  id: string;
  name: string;
  created_at: string;
  archive_count: number;
};

export type TagSummary = {
  id: string;
  name: string;
};

export type CollectionSummary = {
  id: string;
  name: string;
};

export type CollectionRecord = CollectionSummary & {
  archive_count: number;
};
