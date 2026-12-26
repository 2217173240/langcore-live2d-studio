import type { Live2DPhysicsEngine, RigManifest, CharacterRenderConfig } from 'banana-live2d-player';

/** Every rig switch replaces all three settings, including omitted values. */
export function configureRigPhysics(
  engine: Live2DPhysicsEngine,
  rig: Pick<RigManifest, 'physics' | 'physicsFps' | 'headRange'>,
  render: Pick<CharacterRenderConfig, 'hairPhysics'>
) {
  engine.setChains(rig.physics, rig.physicsFps);
  engine.setHeadRange(rig.headRange);
  engine.setHairTuning(render.hairPhysics);
}
