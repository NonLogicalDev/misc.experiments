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
export { sceneAssets, cameraBytes, type SceneAssets } from "./scene/assets";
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
