// Three r188 exposes the crate reader and composer without declarations.
// Keep the adapter surface explicit and exercise it against a binary fixture.
declare module "three/addons/loaders/usd/USDCParser.js" {
  export type ValueRep = { payload: number; isArray: boolean; isInlined: boolean };
  export type Spec = { specType: number; fields: Record<string, unknown> };
  export class USDCParser {
    parseData(buffer: ArrayBuffer): {specsByPath: Record<string, Spec>};
    fields: {valueRep: ValueRep}[];
    _readValue(rep: ValueRep): unknown;
  }
}
declare module "three/addons/loaders/usd/USDComposer.js" {
  import type { Object3D, Group, LoadingManager, ImageLoader } from "three";
  import type { Spec } from "three/addons/loaders/usd/USDCParser.js";
  export class USDComposer {
    constructor(manager: LoadingManager);
    imageLoader: ImageLoader;
    texturePromises: Promise<unknown>[];
    specsByPath: Record<string, Spec>;
    compose(data: {specsByPath: Record<string, Spec>}, assets: Record<string,string>): Group;
    _getAttributes(path: string): Record<string, unknown>;
    applyTransform(obj: Object3D, fields: Spec["fields"], attrs: Spec["fields"]): void;
    _buildMesh(path: string, spec: Spec): Object3D;
  }
}
