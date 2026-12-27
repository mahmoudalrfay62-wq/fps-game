// Bone and body helpers that work on both character rigs in this project.
//
// The Quaternius SWAT rig (char-swat.glb) names bones "Hand.R", "UpperLeg.L" and so on, and three
// sanitises the dots away, so a lookup has to try three spellings. The Mixamo rig names them
// mixamorigRightHand, mixamorigLeftUpLeg and so on with no separator. Both rigs are in play while
// the character is swapped, so every lookup goes through here instead of being spelled out at the
// call site.
import * as THREE from 'three';

export const BONES = {
  hips:      ['Hips', 'mixamorigHips'],
  spine:     ['Spine', 'mixamorigSpine'],
  chest:     ['Chest', 'mixamorigSpine1', 'mixamorigSpine2'],
  neck:      ['Neck', 'mixamorigNeck'],
  head:      ['Head', 'mixamorigHead'],
  shoulderR: ['Shoulder.R', 'mixamorigRightShoulder'],
  upperArmR: ['UpperArm.R', 'mixamorigRightArm'],
  lowerArmR: ['LowerArm.R', 'mixamorigRightForeArm'],
  handR:     ['Hand.R', 'Wrist.R', 'mixamorigRightHand'],
  shoulderL: ['Shoulder.L', 'mixamorigLeftShoulder'],
  upperArmL: ['UpperArm.L', 'mixamorigLeftArm'],
  lowerArmL: ['LowerArm.L', 'mixamorigLeftForeArm'],
  handL:     ['Hand.L', 'Wrist.L', 'mixamorigLeftHand'],
  upperLegR: ['UpperLeg.R', 'mixamorigRightUpLeg'],
  lowerLegR: ['LowerLeg.R', 'mixamorigRightLeg'],
  footR:     ['Foot.R', 'mixamorigRightFoot'],
  upperLegL: ['UpperLeg.L', 'mixamorigLeftUpLeg'],
  lowerLegL: ['LowerLeg.L', 'mixamorigLeftLeg'],
  footL:     ['Foot.L', 'mixamorigLeftFoot'],
};

/** every spelling three might have produced for a bone name */
function spellings(name) {
  return [name, name.replace(/\./g, ''), name.replace(/\./g, '_')];
}

export function findBone(root, key) {
  const list = BONES[key] || [key];
  for (const n of list) {
    for (const s of spellings(n)) {
      const b = root.getObjectByName(s);
      if (b) return b;
    }
  }
  return null;
}

/** true when this rig is the Mixamo one, which is what the viewmodel and the blend constants key off */
export function isMixamo(root) {
  return !!root.getObjectByName('mixamorigHips');
}

/**
 * Hide everything of a single-mesh body below a height, without touching the asset.
 * Both rigs ship the body as one skinned mesh, so there is no torso mesh to switch off: a
 * horizontal clipping plane through the chest is the standard way to keep only the arms and
 * shoulders in a first-person view. The plane is in world space, so pass the world height of the
 * cut. Returns the plane so a caller can move it.
 */
export function clipBelow(mesh, worldY, renderer) {
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -worldY);
  const mats = [];
  mesh.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of list) {
      m.clippingPlanes = [plane];
      m.clipShadows = true;
      m.needsUpdate = true;
      mats.push(m);
    }
  });
  if (renderer) renderer.localClippingEnabled = true;
  return { plane, materials: mats };
}
