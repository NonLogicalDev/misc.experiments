export type Extension = { name?: string; typedConfig?: Record<string, any> };
export type Checkpoint = {
  id: string;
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
export type Node = {
  id: string;
  title?: string;
  notes?: string;
  checkpointId?: string;
  dependencies?: Record<
    string,
    { artifactId?: string; upstream?: { nodeId: string; port: string } }
  >;
  outputs?: Record<string, unknown>;
  typedConfig?: Record<string, any>;
  executor?: Extension;
  viewers?: Extension[];
};
export type Graph = {
  nodes?: Node[];
  links?: { fromId: string; toId: string; relation?: string }[];
};
export type Resource = { id: string; revision: string; content: Extension };
export type Artifact = { id: string; locations?: string[]; mediaType?: string };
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
  inputs?: Record<string, string>;
  outputs?: Record<string, string>;
  error?: string;
};
export type Selection =
  | { kind: "checkpoint"; id: string }
  | { kind: "node"; id: string; graph: string; revision: string };
