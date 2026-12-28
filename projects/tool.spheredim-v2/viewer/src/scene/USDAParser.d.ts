declare module "three/addons/loaders/usd/USDAParser.js" {
  export interface UsdaBlock {
    [key: string]: string | UsdaBlock;
  }
  export class USDAParser {
    parseText(text: string): UsdaBlock;
  }
}
