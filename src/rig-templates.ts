// The rig templates the desktop app ships (vendor/dust3d/application/resources/rig_*.xml):
// rig types and their bone names, for assigning bones to edges. The engine reads the
// same files for rigging (engine.worker.ts).

import { type RigTemplate, rigTemplateMap } from './rig-template-parse.ts';

export type { RigTemplate };

const sources = Object.values(
  import.meta.glob('../vendor/dust3d/application/resources/rig_*.xml', { query: '?raw', import: 'default', eager: true }),
) as string[];

/** By rig type, in the desktop's order. */
export const rigTemplates: Map<string, RigTemplate> = rigTemplateMap(sources);
