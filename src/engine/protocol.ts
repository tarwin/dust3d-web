// Messages between the page (client.ts) and the engine worker (engine.worker.ts).

export type ToEngine =
  | { type: 'generate'; id: number; xml: string; rootDirty: boolean; resetCache?: boolean }
  | { type: 'setSmoothShadingAngle'; degrees: number }
  /** A document's .ds3 assets (imported models, images); replaces the previous set. */
  | { type: 'setAssets'; assets: { name: string; data: Uint8Array }[] }
  /** Texture the mesh of generation `id`, if it is still the latest (and rig it, if the document has a rig type). */
  | { type: 'texture'; id: number; maxAtlasSize: number }
  /** A full generation in a cache of its own, with the core's seam report; the live document's cache is untouched. */
  | { type: 'probe'; id: number; xml: string }
  /** Generate an animation on the rig of texture job `id`. */
  | { type: 'animate'; id: number; job: number; animationType: string; params: Record<string, string> };

export interface MeshBuffers {
  /** xyz per triangle corner (unindexed) */
  positions: Float32Array;
  normals: Float32Array;
  /** rgba per triangle corner */
  colors: Float32Array;
  /** line segments of the quad/triangle faces: xyz xyz per edge */
  edges: Float32Array;
}

/**
 * The core's preview meshes of the components it regenerated (the desktop's part
 * thumbnails), in the core's space, not normalised. A component missing from a result
 * kept its previous preview; one with no triangles has nothing to show.
 */
export interface ComponentPreviews {
  components: { id: string; vertices: number; indices: number }[];
  /** per component in order: xyz per vertex, then rgb per vertex */
  floats: Float32Array;
  /** per component in order: triangle vertex indices (into its own vertices) */
  indices: Uint32Array;
}

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA rows top first (glTF's UV origin) */
  data: Uint8ClampedArray<ArrayBuffer>;
}

export interface RigData {
  bones: { name: string; parent: string }[];
  /** 4 bone indices per triangle corner */
  skinJoints: Float32Array;
  /** 4 weights per triangle corner (summing to 1) */
  skinWeights: Float32Array;
  /** per bone: 16 rest-world then 16 inverse-bind floats, column-major */
  boneMatrices: Float32Array;
  /** the rigged mesh and bones are this much higher than the plain mesh (stood on y = 0) */
  groundOffset: number;
}

export interface AnimationParameter {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface AnimationTypeInfo {
  rig: string;
  /** a legacy name, kept for old documents; not offered for new animations */
  alias: boolean;
  duration: number;
  samples: number;
  loop: boolean;
  parameters: AnimationParameter[];
}

export interface AnimationClipData {
  duration: number;
  loop: boolean;
  frames: number;
  rootMotion: string;
  movementSpeed: number;
  movementDirection: [number, number];
  events: { name: string; time: number; bone: string }[];
  /** per frame: time, then 16 world-matrix floats per bone (the rig's bone order) */
  data: Float32Array;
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
  rig?: RigData;
  /** why a rigged document did not rig */
  rigError?: string;
}

export type FromEngine =
  | { type: 'ready'; threads: number; animationTypes: Record<string, AnimationTypeInfo> }
  | { type: 'animation'; job: number; status: 0 | 1 | 3; ms: number; log: string; clip?: AnimationClipData }
  | {
      type: 'result';
      id: number;
      /** 0 failed, 1 ok, 2 some parts failed (the rest is still there) */
      status: 0 | 1 | 2;
      /** time spent inside the core */
      ms: number;
      log: string;
      mesh: MeshBuffers;
      previews: ComponentPreviews;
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
  | {
      type: 'probe';
      id: number;
      status: 0 | 1 | 2;
      ms: number;
      log: string;
      /** xyz per triangle corner */
      positions: Float32Array;
      /** the core's SEAM_REPORT lines */
      seams: string;
    }
  | { type: 'error'; message: string };
