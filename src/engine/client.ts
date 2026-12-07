// Page-side handle on the engine worker.

import type { AnimationClipData, AnimationTypeInfo, ComponentPreviews, FromEngine, MeshBuffers, TexturedMesh, ToEngine } from './protocol.ts';

export interface AnimationResult {
  job: number;
  status: 0 | 1 | 3;
  engineMs: number;
  log: string;
  clip?: AnimationClipData;
}

export interface GenerateResult {
  id: number;
  status: 0 | 1 | 2;
  /** time inside the core */
  engineMs: number;
  /** request to result on the page, including queueing and transfer */
  roundTripMs: number;
  log: string;
  mesh: MeshBuffers;
  /** the core's previews of the components this generation rebuilt */
  previews: ComponentPreviews;
}

export interface TextureResult {
  /** the generation the texture belongs to */
  id: number;
  status: 0 | 1 | 3;
  engineMs: number;
  log: string;
  mesh?: TexturedMesh;
}

export interface ProbeResult {
  status: 0 | 1 | 2;
  engineMs: number;
  log: string;
  /** xyz per triangle corner */
  positions: Float32Array;
  /** the core's SEAM_REPORT lines (see src/agent/seams.ts) */
  seams: string;
}

export class EngineClient {
  readonly ready: Promise<{ threads: number; animationTypes: Record<string, AnimationTypeInfo> }>;
  /** Called with each finished generation. Superseded requests never report. */
  onResult?: (result: GenerateResult) => void;
  onError?: (message: string) => void;
  onTexture?: (result: TextureResult) => void;

  private worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'dust3d-engine' });
  private nextId = 1;
  private sentAt = new Map<number, number>();
  private nextJob = 1;
  private animationCallbacks = new Map<number, (result: AnimationResult) => void>();
  private nextProbe = 1;
  private probeCallbacks = new Map<number, (result: ProbeResult) => void>();

  constructor() {
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = (event: MessageEvent<FromEngine>) => {
        const message = event.data;
        if (message.type === 'ready') resolve({ threads: message.threads, animationTypes: message.animationTypes });
        else if (message.type === 'animation') {
          const callback = this.animationCallbacks.get(message.job);
          this.animationCallbacks.delete(message.job);
          callback?.({ job: message.job, status: message.status, engineMs: message.ms, log: message.log, clip: message.clip });
        }
        else if (message.type === 'probe') {
          const callback = this.probeCallbacks.get(message.id);
          this.probeCallbacks.delete(message.id);
          callback?.({ status: message.status, engineMs: message.ms, log: message.log, positions: message.positions, seams: message.seams });
        }
        else if (message.type === 'error') {
          reject(new Error(message.message));
          this.onError?.(message.message);
        } else if (message.type === 'texture') {
          this.onTexture?.({ id: message.id, status: message.status, engineMs: message.ms, log: message.log, mesh: message.mesh });
        } else if (message.type === 'result') {
          const sent = this.sentAt.get(message.id) ?? performance.now();
          // Anything sent before this one was superseded in the worker's queue.
          for (const id of this.sentAt.keys()) if (id <= message.id) this.sentAt.delete(id);
          this.onResult?.({
            id: message.id,
            status: message.status,
            engineMs: message.ms,
            roundTripMs: performance.now() - sent,
            log: message.log,
            mesh: message.mesh,
            previews: message.previews,
          });
        }
      };
      this.worker.onerror = (event) => {
        reject(new Error(event.message));
        this.onError?.(event.message);
      };
    });
  }

  /**
   * Queue the snapshot XML for generation. Parts and components marked __dirty="true"
   * are rebuilt, and the root when rootDirty; the rest come from the engine's cache.
   * Pass resetCache when the document is replaced (everything is rebuilt then).
   * Returns the request id.
   */
  generate(xml: string, options: { rootDirty?: boolean; resetCache?: boolean } = {}): number {
    const id = this.nextId++;
    this.sentAt.set(id, performance.now());
    this.send({ type: 'generate', id, xml, rootDirty: options.rootDirty ?? true, resetCache: options.resetCache });
    return id;
  }

  /** A document's .ds3 assets (imported models, images). Send before its first generate. */
  setAssets(assets: { name: string; data: Uint8Array }[]) {
    this.send({ type: 'setAssets', assets: assets.map(({ name, data }) => ({ name, data })) });
  }

  /** UV-unwrap and texture generation `id`'s mesh (skipped, status 3, if no longer the latest). */
  texture(id: number, maxAtlasSize = 2048) {
    this.send({ type: 'texture', id, maxAtlasSize });
  }

  /** Generate an animation on the rig of the texture result for generation `id`. */
  animate(id: number, animationType: string, params: Record<string, string>): Promise<AnimationResult> {
    const job = this.nextJob++;
    const result = new Promise<AnimationResult>((resolve) => this.animationCallbacks.set(job, resolve));
    this.send({ type: 'animate', id, job, animationType, params });
    return result;
  }

  /**
   * Generate a snapshot XML from scratch, in a cache of its own, for measuring (seams,
   * mesh checks): the live document's cache, previews and texture are untouched. Uses the
   * assets last sent with setAssets. Queued behind the live generation.
   */
  probe(xml: string): Promise<ProbeResult> {
    const id = this.nextProbe++;
    const result = new Promise<ProbeResult>((resolve) => this.probeCallbacks.set(id, resolve));
    this.send({ type: 'probe', id, xml });
    return result;
  }

  setSmoothShadingAngle(degrees: number) {
    this.send({ type: 'setSmoothShadingAngle', degrees });
  }

  private send(message: ToEngine) {
    this.worker.postMessage(message);
  }
}
