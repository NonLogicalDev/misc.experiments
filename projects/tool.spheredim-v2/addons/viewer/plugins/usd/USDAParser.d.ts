declare module "three/addons/loaders/usd/USDAParser.js" {
  export interface UsdaBlock {
    [key: string]: string | UsdaBlock;
  }
  export class USDAParser {
    parseData(text: string): {
      specsByPath: Record<string, { fields: { typeName?: string; default?: unknown } }>;
    };
    parseText(text: string): UsdaBlock;
  }
}
