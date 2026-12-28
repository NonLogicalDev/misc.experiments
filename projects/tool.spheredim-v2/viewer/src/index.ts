// Optional building blocks. Importing this entry never mounts the application or loads its CSS.
export * from "./client/api";
export * from "./model/types";
export * from "./model/registry";
export * from "./model/checkpoints";
export { useProjectSession } from "./client/useProjectSession";
export { useRenderer } from "./scene/useRenderer";
export {
  useCameraSelection,
  cameraLayers,
  type CameraChoice,
} from "./scene/useCameraSelection";
export {
  sceneAssets,
  checkpointStage,
  cameraBytes,
  type SceneAssets,
} from "./scene/assets";
export {
  registerPanel,
  useViewer,
  usePanelChannel,
  Workspace,
  type PanelProps,
  type WorkspaceSpec,
  type PanelContext,
} from "./workspace";

export * from "./model/lineage";

export {
  registerPreview,
  previewFor,
  type Preview,
} from "./panels/previewRegistry";

export { readStage, writeStage, type StagePrim } from "./scene/usdStage";
export { bindStage } from "./scene/pointLayers";

export {
  SceneStage,
  worldMatrix,
  isVisible,
  type Prim,
  type PrimData,
  type PrimSpec,
  type Geometry,
  type Surface,
} from "./scene/stage";
export {
  composeScene,
  sceneCameras,
  geometryReaders,
  type SceneSource,
  type Importer,
} from "./scene/compose";
export { projectSource, checkpointScene } from "./scene/assets";
export type { LayerSpec, BoundLayer } from "./scene/layers";
