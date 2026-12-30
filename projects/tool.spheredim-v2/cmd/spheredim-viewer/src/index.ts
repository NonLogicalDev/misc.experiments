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
  registerArtifactViewer,
  registerPreview,
  previewFor,
  type Preview,
} from "./panels/previewRegistry";

export { registerFileAction, type FileActionProps } from "./panels/FileActions";
export { registerNodeViewers } from "./workspace/nodeViewers";
export { registerProjectArtifactAction, registerServiceDetail, type ServiceDetailProps } from "./panels/serviceDetails";
export { bindStage } from "../plugins/scene/pointLayers";

export {
  SceneStage,
  worldMatrix,
  isVisible,
  type Prim,
  type PrimData,
  type PrimSpec,
  type Geometry,
  type Surface,
} from "../plugins/scene/stage";
export {
  composeScene,
  sceneCameras,
  geometryReaders,
  registerGeometryReader,
  type SceneSource,
  type Importer,
} from "../plugins/scene/compose";
export { projectSource, checkpointScene } from "./scene/assets";
export type { LayerSpec, BoundLayer } from "../plugins/scene/layers";
