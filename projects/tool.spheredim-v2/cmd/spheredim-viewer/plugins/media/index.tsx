import { registerServiceDetail } from "../../src/panels/serviceDetails";
import { fileService } from "./archive";
import { BrowseResources } from "./ResourceBrowser";
import { FileCache } from "./FileCache";
import { registerMediaPreviews } from "./previews";

export function register() {
  const removeCache = registerServiceDetail(fileService, FileCache, BrowseResources);
  const removePreviews = registerMediaPreviews();
  return () => {
    removePreviews();
    removeCache();
  };
}
