import { registerProjectArtifactAction, registerServiceDetail } from "../../src/panels/serviceDetails";
import { fileService } from "./archive";
import { BrowseProjectFiles, BrowseResources } from "./ResourceBrowser";
import { FileCache } from "./FileCache";
import { registerMediaPreviews } from "./previews";

export function register() {
  const removeFiles = registerProjectArtifactAction("files", BrowseProjectFiles);
  const removeCache = registerServiceDetail(fileService, FileCache, BrowseResources);
  const removePreviews = registerMediaPreviews();
  return () => {
    removePreviews();
    removeCache();
    removeFiles();
  };
}
