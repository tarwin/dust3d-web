// Messages between the page (client.ts) and the engine worker (engine.worker.ts).

export type ToEngine =
  | { type: 'generate'; id: number; xml: string; rootDirty: boolean; resetCache?: boolean }
  | { type: 'setSmoothShadingAngle'; degrees: number }
  /** A document's .ds3 assets (imported models, images); replaces the previous set. */
  | { type: 'setAssets'; assets: { name: string; data: Uint8Array }[] }
  /** Texture the mesh of generation `id`, if it is still the latest. */
  | { type: 'texture'; id: number; maxAtlasSize: number };

export interface MeshBuffers {
  /** xyz per triangle corner (unindexed) */
  positions: Float32Array;
  normals: Float32Array;
  /** rgba per triangle corner */
  colors: Float32Array;
  /** line segments of the quad/triangle faces: xyz xyz per edge */
  edges: Float32Array;
}

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA rows top first (glTF's UV origin) */
  data: Uint8ClampedArray<ArrayBuffer>;
}

export interface TexturedMesh extends MeshBuffers {
  /** uv per triangle corner */
  uvs: Float32Array;
  color: RgbaImage;
  normal?: RgbaImage;
  /** occlusion R, roughness G, metalness B (glTF's packing) */
  orm?: RgbaImage;
  hasMetalness: boolean;
  hasRoughness: boolean;
  hasOcclusion: boolean;
  /** some part asks for transparency */
  alpha: boolean;
}

export type FromEngine =
  | { type: 'ready'; threads: number }
  | {
      type: 'result';
      id: number;
      /** 0 failed, 1 ok, 2 some parts failed (the rest is still there) */
      status: 0 | 1 | 2;
      /** time spent inside the core */
      ms: number;
      log: string;
      mesh: MeshBuffers;
    }
  | {
      type: 'texture';
      id: number;
      /** 0 failed, 1 ok, 3 stale (a newer mesh replaced it; nothing done) */
      status: 0 | 1 | 3;
      ms: number;
      log: string;
      mesh?: TexturedMesh;
    }
  | { type: 'error'; message: string };
