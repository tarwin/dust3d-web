// Messages between the page (client.ts) and the engine worker (engine.worker.ts).

export type ToEngine =
  | { type: 'generate'; id: number; xml: string; rootDirty: boolean; resetCache?: boolean }
  | { type: 'setSmoothShadingAngle'; degrees: number };

export interface MeshBuffers {
  /** xyz per triangle corner (unindexed) */
  positions: Float32Array;
  normals: Float32Array;
  /** rgba per triangle corner */
  colors: Float32Array;
  /** line segments of the quad/triangle faces: xyz xyz per edge */
  edges: Float32Array;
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
  | { type: 'error'; message: string };
