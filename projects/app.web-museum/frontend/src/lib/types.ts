export type ArchiveRecord = {
  id: string;
  title: string;
  original_url: string | null;
  captured_at: string | null;
  created_at: string;
  source_filename: string;
  file_name: string;
  size_bytes: number;
  sha256: string;
  page_count: number;
  tags: TagSummary[];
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
