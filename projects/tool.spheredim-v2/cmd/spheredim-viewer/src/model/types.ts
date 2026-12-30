export type Extension = { name?: string; typedConfig?: Record<string, any> };
export type RetentionTag =
  | "MAINLINE"
  | "INTERMEDIATE"
  | "TEMP"
  | "RETENTION_TAG_UNSPECIFIED";
export type Checkpoint = {
  id: string;
  composed?: boolean;
  retentionTag?: RetentionTag;
  title?: string;
  notes?: string;
  outputs?: Record<string, string>;
  views?: Extension[];
  parentIds?: string[];
  origins?: {
    graph?: { id: string; revision: string };
    nodeId?: string;
    attemptId?: string;
  }[];
};
export type Media = {
  artifactType?: string;
  mediaType?: string;
  contentType?: string;
  memberMediaTypes?: string[];
};
export type Node = {
  id: string;
  title?: string;
  notes?: string;
  checkpointId?: string;
  dependencies?: Record<
    string,
    Media & { artifactId?: string; upstream?: { nodeId: string; port: string } }
  >;
  outputs?: Record<string, Media & { artifactId?: string }>;
  typedConfig?: Record<string, any>;
  executor?: Extension;
  viewers?: Extension[];
};
export type Graph = {
  nodes?: Node[];
  links?: { fromId: string; toId: string; relation?: string }[];
};
export type Resource = { id: string; revision: string; content: Extension };
export type Artifact = Media & {
  id: string;
  retentionTag?: RetentionTag;
  availability?: "AVAILABLE" | "EXPIRED" | "EVICTED";
  locations?: string[];
  sizeBytes?: string;
};
export function unavailableReason(artifact?: Artifact) {
  if (artifact?.availability === "EXPIRED") return "Expired";
  if (artifact?.availability === "EVICTED") return "Evicted";
}

export type Project = {
  id: string;
  title?: string;
  preferredCheckpointId?: string;
  checkpoints?: Checkpoint[];
  resources?: Resource[];
  artifacts?: Artifact[];
};
export type Attempt = {
  id: string;
  node_id: string;
  graph_id: string;
  revision: string;
  status: string;
  exit_code?: number;
  checkpoint_id?: string;
  started_at?: string;
  updated_at?: string;
  progress?: { done?: number | string; total?: number | string; unit?: string };
  inputs?: Record<string, string>;
  outputs?: Record<string, string>;
  error?: string;
};
export type Selection =
  | { kind: "checkpoint"; id: string }
  | { kind: "node"; id: string; graph: string; revision: string };
