/**
 * Engine Capability Directory (zero Cubism SDK, zero character-specific branches).
 *
 * Domain ownership map — reuse these modules instead of duplicating deformation or rig logic:
 * - `partRole`: PartRole enum/classification and head-attachment eligibility.
 * - `rigAnchors`: Unified rig anchors, tail spine metrics, bust classification, mesh axis breaks.
 * - `skullSurface`: Orthographic 3D skull projection, face turn silhouettes, alpha contour distances.
 * - `webglShaders`: WebGL2 GLSL 300 es vertex/fragment sources and shader/program compilation.
 * - `head9Axis`: 9-axis head warp grids, angle-driven opacity, and dynamic Z-order sorting.
 * - `expressionFrame`: Eye-line expression frames and mouth/eyelid landmark deformations.
 * - `vbridgerMouth`: Fine VBridger mouth press/teeth/scale and nose sneer kinematics.
 * - `tongueOut`: Dedicated and procedural tongue-out opacity, pass planning, and protrusion.
 * - `clothPhysics`: Unified skirt cloth domain, S-wave Bézier drape, and hanging sleeve physics.
 * - `armKinematics`: Articulated upper/lower arm FK solver.
 * - `gripBinding`: Acyclic multi-hop prop/hand grip binding grid sampling and offsets.
 * - `zAnchor`: Declarative relative draw-order (`zAnchor`) fractional `zIndex` resolver.
 * - `hairRoots`: Crown depth constants and hair root weight bands.
 * - `physics`: Coupled multi-pendulum Physics3 engine (hair, skirt, ribbons, accessories).
 * - `physicsChains`: Pendulum chain constants and rig.json `physics.chains` frequency / damping-ratio tuning.
 * - `hairKeyforms`: Reference head-turn/pitch hair keyform grids and dome fringe solver.
 * - `bezierWarp`: Cubic Bézier warp evaluation, 1D Bézier paths, pendulum chain, OneEuroFilter.
 * - `bangsPassPlan`: Multi-layer bangs pass planning and cast-shadow opacity helpers.
 * - `eyeGazeConfig`: Per-rig eye gaze scaling and starry-eye gaze resolution.
 * - `eyeLayerOpacity`: Closed-eye, starry-eye, and manifest eye overlay opacity normalization.
 * - `body6Dof`: 6-DoF upper-body projection frame.
 * - `audioLipSync`: Offline/live audio formant & energy lip-sync analysis.
 * - `webglRenderer`: Top-level Live2DWebGLRenderer orchestrating GPU passes and deform loops.
 */

export * from './partRole';
export * from './rigAnchors';
export * from './skullSurface';
export * from './webglShaders';
export * from './head9Axis';
export * from './expressionFrame';
export * from './vbridgerMouth';
export * from './tongueOut';
export * from './clothPhysics';
export * from './armKinematics';
export * from './gripBinding';
export * from './zAnchor';
export * from './hairRoots';
export * from './physics';
export * from './physicsChains';
export * from './hairKeyforms';
export * from './bezierWarp';
export * from './bangsPassPlan';
export * from './eyeGazeConfig';
export * from './eyeLayerOpacity';
export * from './body6Dof';
export * from './audioLipSync';
export * from './webglRenderer';
