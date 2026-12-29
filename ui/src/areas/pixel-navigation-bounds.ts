import type { SceneDescriptor } from './pixel-scene';

/**
 * Where the simulation may stand or aim: the WHOLE grid.
 *
 * There is deliberately no synthetic border margin, for any layout. The authored
 * walk mask is the only border rule - the generated office walls its border in
 * the mask itself (only the entrance keeps its door tiles), and a custom layout
 * paints its own floor right up to the edge. A fixed margin was a second,
 * invisible rule that made a resident stop one tile short of the right edge.
 */
export function navigationBounds(scene: SceneDescriptor): [number, number, number, number] {
    return [0, 0, scene.cols - 1, scene.rows - 1];
}
