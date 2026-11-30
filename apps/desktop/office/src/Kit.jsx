// Furniture from Kenney's Furniture Kit (CC0). <Kit name="desk" size={[w, h, d]} /> loads the model,
// fits it into that box (fit="box" stretches each axis, fit="width" keeps proportions) and stands it on
// the floor at the group's origin, centred.
import { Component, Suspense, useMemo } from 'react';
import * as THREE from 'three';
import { useGLTF } from '@react-three/drei';

const url = (name) => `./kit/furniture/${name}.glb`;

function Model({ name, size, fit = 'box', rotY = 0, color }) {
  const { scene } = useGLTF(url(name), false, false);
  const obj = useMemo(() => {
    const o = scene.clone(true);
    o.rotation.y = rotY;
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o);
    const s = box.getSize(new THREE.Vector3());
    const [w, h, d] = size;
    const k = fit === 'width' ? [w / s.x, w / s.x, w / s.x] : fit === 'height' ? [h / s.y, h / s.y, h / s.y] : [w / s.x, h / s.y, d / s.z];
    const wrap = new THREE.Group();
    o.position.set(-(box.min.x + s.x / 2), -box.min.y, -(box.min.z + s.z / 2));
    wrap.add(o);
    wrap.scale.set(...k);
    wrap.traverse((m) => {
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = true;
      if (color) { m.material = m.material.clone(); m.material.color.set(color); }
    });
    return wrap;
  }, [scene, size.join(','), fit, rotY, color]); // eslint-disable-line react-hooks/exhaustive-deps
  return <primitive object={obj} />;
}

class Fallback extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback ?? null : this.props.children; }
}

export default function Kit({ fallback = null, ...props }) {
  return (
    <Fallback fallback={fallback}>
      <Suspense fallback={fallback}><Model {...props} /></Suspense>
    </Fallback>
  );
}

for (const n of ['desk', 'chairDesk', 'computerKeyboard', 'computerMouse', 'pottedPlant', 'loungeSofa']) useGLTF.preload(url(n), false, false);
