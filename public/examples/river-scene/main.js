// A river scene built from models made in Dust3D Web (see README.md).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// ---------------------------------------------------------------------------------
// Renderer, camera, lights

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#9fd3e8');
scene.fog = new THREE.Fog('#9fd3e8', 22, 48);

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 200);
camera.position.set(9, 6.5, 11);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.4, 0);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 3;
controls.maxDistance = 30;
controls.autoRotateSpeed = 0.6;

scene.add(new THREE.HemisphereLight('#dff1ff', '#5c6b3a', 1.4));
const sun = new THREE.DirectionalLight('#fff3dc', 2.4);
sun.position.set(8, 14, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 40 });
sun.shadow.bias = -0.0005;
scene.add(sun);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------------------------
// Terrain and water: a river along x, banks rising on both sides

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function heightAt(x, z) {
  const az = Math.abs(z);
  const noise = 0.28 * (Math.sin(0.6 * x + 1.3) * Math.cos(0.45 * z) + 0.5 * Math.sin(1.3 * x - 0.8 * z));
  return -0.8 + 1.05 * smoothstep(2.4, 4.4, az) + 0.7 * smoothstep(7, 17, az) + noise * smoothstep(3.6, 7, az);
}

{
  const geometry = new THREE.PlaneGeometry(60, 60, 90, 90).rotateX(-Math.PI / 2);
  const position = geometry.attributes.position;
  const colors = [];
  const sand = new THREE.Color('#dcc78f');
  const grass = new THREE.Color('#6fae4c');
  const darkGrass = new THREE.Color('#58963f');
  const mud = new THREE.Color('#8f7d55');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const y = heightAt(x, z);
    position.setY(i, y);
    const c = y < -0.1 ? mud.clone() : y < 0.32 ? sand.clone() : (Math.sin(x * 2.1) * Math.cos(z * 1.7) > 0 ? grass : darkGrass).clone();
    c.offsetHSL(0, 0, (Math.sin(x * 7.1 + z * 3.3) * 0.5) * 0.03);
    colors.push(c.r, c.g, c.b);
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const terrain = new THREE.Mesh(
    geometry.toNonIndexed(),
    new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }),
  );
  terrain.geometry.computeVertexNormals();
  terrain.receiveShadow = true;
  scene.add(terrain);
}

const water = (() => {
  const geometry = new THREE.PlaneGeometry(60, 7.4, 70, 10).rotateX(-Math.PI / 2).toNonIndexed();
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ color: '#3d9cc4', transparent: true, opacity: 0.82, flatShading: true, roughness: 0.25, metalness: 0.1 }),
  );
  mesh.receiveShadow = true;
  scene.add(mesh);
  const base = geometry.attributes.position.array.slice();
  return {
    update(t) {
      const p = geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = base[i * 3];
        const z = base[i * 3 + 2];
        p.setY(i, 0.05 * Math.sin(x * 0.9 + t * 1.6) + 0.035 * Math.sin(z * 2.3 - t * 1.1 + x * 0.4));
      }
      p.needsUpdate = true;
      geometry.computeVertexNormals();
    },
  };
})();

// ---------------------------------------------------------------------------------
// Models

const loader = new GLTFLoader();
const names = ['crocodile', 'toucan', 'piranha', 'snake', 'turtle', 'dragonfly', 'palm_tree', 'pine_tree', 'leafy_tree', 'rock'];
const gltfs = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await loader.loadAsync(`./models/${n}.glb`)])));
document.getElementById('loading').remove();

/** A copy of a model (skinned ones need SkeletonUtils), scaled, casting shadows. */
function place(name, scale, x, y, z, rotY = 0) {
  const object = SkeletonUtils.clone(gltfs[name].scene);
  object.scale.setScalar(scale);
  object.position.set(x, y, z);
  object.rotation.y = rotY;
  object.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false; // skinned meshes move away from their bind-pose bounds
    }
  });
  scene.add(object);
  return object;
}

/** An animation mixer with every clip of the model as a named action. */
function animate(object, name) {
  const mixer = new THREE.AnimationMixer(object);
  const actions = Object.fromEntries(gltfs[name].animations.map((clip) => [clip.name, mixer.clipAction(clip)]));
  return { mixer, actions };
}

/** Play a one-shot clip over a looping one, then fade back. */
function oneShot(creature, shot, loop, onDone) {
  const a = creature.actions[shot];
  const base = creature.actions[loop];
  a.reset().setLoop(THREE.LoopOnce, 1);
  a.clampWhenFinished = true;
  a.play();
  base.crossFadeTo(a, 0.12, false);
  const finished = (e) => {
    if (e.action !== a) return;
    creature.mixer.removeEventListener('finished', finished);
    base.reset().play();
    a.crossFadeTo(base, 0.25, false);
    onDone?.();
  };
  creature.mixer.addEventListener('finished', finished);
}

// A seeded random, so the trees grow in the same places every time.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

// ---- trees and rocks
const taken = [];
function freeSpot(minZ, maxZ, gap) {
  for (let tries = 0; tries < 60; tries++) {
    const x = -20 + rand() * 40;
    const z = (rand() < 0.5 ? -1 : 1) * (minZ + rand() * (maxZ - minZ));
    if (taken.every(([tx, tz]) => Math.hypot(tx - x, tz - z) > gap)) {
      taken.push([x, z]);
      return [x, z];
    }
  }
  return null;
}
// keep the paths of the turtle and the snake clear
taken.push([0, 4.1], [-4, 4.1], [4, 4.1], [-6, -6.5], [-8.5, -6.5], [-3.5, -6.5]);
// and the view from the starting camera
for (let i = 0; i <= 6; i++) taken.push([9 - i * 0.9, 11 - i * 1.1]);

const swaying = [];
const plant = (name, count, minZ, maxZ, gap, scale) => {
  for (let i = 0; i < count; i++) {
    const spot = freeSpot(minZ, maxZ, gap);
    if (!spot) continue;
    const [x, z] = spot;
    const tree = place(name, scale * (0.8 + rand() * 0.45), x, heightAt(x, z) - 0.05, z, rand() * Math.PI * 2);
    swaying.push({ tree, phase: rand() * 10 });
  }
};
plant('palm_tree', 9, 4.4, 7, 2.2, 3.2);
plant('leafy_tree', 14, 6.5, 13, 2.6, 2.6);
plant('pine_tree', 22, 10, 22, 2.4, 3.4);

const rockSpots = [[-6, -6.5, 1.6], [1.5, 3.0, 1.2], [-9, 2.9, 1.0], [7, -2.9, 1.3], [11, 3.3, 0.9], [-13, -3.2, 1.4], [4.5, -5.5, 1.1]];
for (const [x, z, s] of rockSpots) place('rock', s, x, heightAt(x, z) - 0.05, z, rand() * Math.PI * 2);
for (let i = 0; i < 18; i++) {
  const spot = freeSpot(3.4, 16, 1.2);
  if (spot) place('rock', 0.35 + rand() * 0.5, spot[0], heightAt(spot[0], spot[1]) - 0.04, spot[1], rand() * 6);
}

// ---- the crocodile: patrols the river half under water
const croc = { object: place('crocodile', 1.7, 0, -0.17, 0), s: 0, busy: false };
Object.assign(croc, animate(croc.object, 'crocodile'));
croc.actions.walk.timeScale = 0.8;
croc.actions.walk.play();
const crocPath = (s) => new THREE.Vector3(Math.cos(s) * 8, -0.17, Math.sin(s * 2) * 1.1);
const crocHead = () => croc.object.localToWorld(new THREE.Vector3(0, 0.12, 0.48));

function crocAttack() {
  if (croc.busy) return;
  croc.busy = true;
  oneShot(croc, 'attack', 'walk', () => (croc.busy = false));
}

// ---- piranhas: leap out of the river
const fish = [];
for (let i = 0; i < 4; i++) {
  const f = { object: place('piranha', 0.42, 0, -2, 0), t: 0, jumping: false, wait: 2 + rand() * 6, eaten: false };
  Object.assign(f, animate(f.object, 'piranha'));
  f.actions.swim.timeScale = 3;
  f.actions.swim.play();
  f.object.visible = false;
  fish.push(f);
}
function jump(f, from, dir, distance = 1.8, height = 1.3, duration = 1.1) {
  Object.assign(f, { from: from.clone().setY(-0.25), dir: dir.clone().normalize(), distance, height, duration, t: 0, jumping: true, eaten: false });
  f.object.visible = true;
  splash(f.from);
}

// ---- splashes
const drops = [];
const dropGeometry = new THREE.IcosahedronGeometry(0.06, 0);
const dropMaterial = new THREE.MeshStandardMaterial({ color: '#e6f6ff', flatShading: true, transparent: true });
function splash(at, count = 14) {
  for (let i = 0; i < count; i++) {
    const mesh = new THREE.Mesh(dropGeometry, dropMaterial.clone());
    mesh.position.copy(at).setY(0.05);
    const a = rand() * Math.PI * 2;
    const v = new THREE.Vector3(Math.cos(a) * (0.6 + rand()), 2 + rand() * 2, Math.sin(a) * (0.6 + rand()));
    scene.add(mesh);
    drops.push({ mesh, v, life: 0 });
  }
}

// ---- "chomp!"
function chomp(at) {
  const p = at.clone().project(camera);
  const el = document.createElement('div');
  el.className = 'chomp';
  el.textContent = 'CHOMP!';
  el.style.left = `${((p.x + 1) / 2) * innerWidth - 50}px`;
  el.style.top = `${((1 - p.y) / 2) * innerHeight - 40}px`;
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.transform = 'translateY(-60px) scale(1.3)';
    el.style.opacity = '0';
  });
  setTimeout(() => el.remove(), 1000);
}

// ---- toucans: circle over the trees
const toucans = [
  { center: [-6, 3.6, 8], radius: 4.5, speed: 0.35, phase: 0 },
  { center: [5, 4.2, 9], radius: 5.5, speed: -0.28, phase: 2 },
  { center: [0, 3.2, -8], radius: 5, speed: 0.32, phase: 4 },
].map((b) => {
  const t = { ...b, object: place('toucan', 0.55, 0, 0, 0) };
  Object.assign(t, animate(t.object, 'toucan'));
  t.actions.fly.timeScale = 1.6;
  t.actions.fly.time = b.phase;
  t.actions.fly.play();
  return t;
});

// ---- dragonflies: no clip, the wings are flapped here, bone by bone
const dragonflies = [];
for (let i = 0; i < 5; i++) {
  const object = place('dragonfly', 0.3, 0, 1, 0);
  object.updateMatrixWorld(true);
  const toModel = new THREE.Matrix4().copy(object.matrixWorld).invert();
  const wings = [];
  object.traverse((o) => {
    if (!o.isBone || !/(Left|Right)Wing$/.test(o.name)) return;
    // the model's forward axis (+z) in the wing's parent space: flap around it
    const parentInModel = new THREE.Matrix4().multiplyMatrices(toModel, o.parent.matrixWorld);
    const axis = new THREE.Vector3(0, 0, 1).transformDirection(parentInModel.invert());
    wings.push({ bone: o, rest: o.quaternion.clone(), axis, sign: o.name.startsWith('Left') ? 1 : -1 });
  });
  dragonflies.push({ object, wings, phase: rand() * 100, center: new THREE.Vector3(-8 + i * 4, 0.9, (rand() - 0.5) * 3), last: new THREE.Vector3() });
}

// ---- the turtle: plods along the beach and back
const turtle = { object: place('turtle', 0.75, 0, 0, 4.1), x: 0, dir: 1, hiding: 0 };
Object.assign(turtle, animate(turtle.object, 'turtle'));
turtle.actions.walk.timeScale = 0.7;
turtle.actions.walk.play();

// ---- the snake: slithers around the rock on the far bank
const snake = { object: place('snake', 1.3, 0, 0, 0), s: 0, busy: false };
Object.assign(snake, animate(snake.object, 'snake'));
snake.actions.slither.play();
const snakePath = (s) => {
  const x = -6 + Math.cos(s) * 2.6;
  const z = -6.5 + Math.sin(s) * 1.7;
  return new THREE.Vector3(x, heightAt(x, z) + 0.01, z);
};

// ---------------------------------------------------------------------------------
// Interaction

document.getElementById('feed').onclick = () => {
  const f = fish.find((x) => !x.jumping);
  if (!f) return;
  const head = crocHead();
  const side = new THREE.Vector3(1, 0, 0).applyQuaternion(croc.object.quaternion).setY(0);
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(croc.object.quaternion).setY(0).normalize();
  // jump across the croc's path, peaking just in front of its snout
  const peak = head.clone().addScaledVector(forward, 0.9);
  jump(f, peak.clone().addScaledVector(side, 0.9), side.clone().negate(), 1.8, 1.15, 1.05);
  f.target = true;
  setTimeout(crocAttack, 80);
};
const spin = document.getElementById('spin');
spin.onclick = () => {
  controls.autoRotate = !controls.autoRotate;
  spin.textContent = controls.autoRotate ? 'Stop rotating' : 'Auto-rotate';
};

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return; // a drag, not a click
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = (object) => raycaster.intersectObject(object, true).length > 0;
  if (hit(croc.object)) crocAttack();
  else if (hit(snake.object) && !snake.busy) {
    snake.busy = true;
    oneShot(snake, 'strike', 'slither', () => (snake.busy = false));
  } else if (hit(turtle.object)) turtle.hiding = 2.5;
});

// ---------------------------------------------------------------------------------
// The loop

const timer = new THREE.Timer();
timer.connect(document);
const up = new THREE.Vector3(0, 1, 0);
renderer.setAnimationLoop((time) => {
  timer.update(time);
  const dt = Math.min(timer.getDelta(), 0.05);
  const t = timer.getElapsed();
  water.update(t);

  // trees sway in the breeze
  for (const { tree, phase } of swaying) {
    tree.rotation.z = 0.018 * Math.sin(t * 0.9 + phase);
    tree.rotation.x = 0.012 * Math.sin(t * 0.7 + phase * 1.3);
  }

  // crocodile
  croc.mixer.update(dt);
  if (!croc.busy) croc.s += dt * 0.07;
  const cp = crocPath(croc.s);
  croc.object.position.copy(cp);
  croc.object.lookAt(crocPath(croc.s + 0.02));

  // piranhas
  for (const f of fish) {
    f.mixer.update(dt);
    if (!f.jumping) {
      f.wait -= dt;
      if (f.wait <= 0) {
        const a = rand() * Math.PI * 2;
        jump(f, new THREE.Vector3(-14 + rand() * 28, 0, (rand() - 0.5) * 3.6), new THREE.Vector3(Math.cos(a), 0, Math.sin(a) * 0.4));
      }
      continue;
    }
    f.t += dt;
    const u = f.t / f.duration;
    if (u >= 1) {
      f.jumping = false;
      f.object.visible = false;
      f.wait = 3 + rand() * 7;
      if (!f.eaten) splash(f.object.position);
      continue;
    }
    const pos = f.from.clone().addScaledVector(f.dir, f.distance * u);
    pos.y = -0.25 + 4 * f.height * u * (1 - u);
    const vel = f.dir.clone().multiplyScalar(f.distance).setY(4 * f.height * (1 - 2 * u));
    f.object.position.copy(pos);
    f.object.lookAt(pos.clone().add(vel));
    // close to the crocodile's jaws as they snap shut?
    if (!f.eaten && croc.busy && pos.distanceTo(crocHead()) < 1.0 && croc.actions.attack.time > 0.5) {
      f.eaten = true;
      f.object.visible = false;
      chomp(pos);
    }
    // a wild jump close by also makes the croc snap
    if (!croc.busy && !f.eaten && u < 0.3 && pos.distanceTo(crocHead()) < 2) crocAttack();
  }

  // splashes
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    d.life += dt;
    d.v.y -= 9 * dt;
    d.mesh.position.addScaledVector(d.v, dt);
    d.mesh.material.opacity = 1 - d.life / 0.8;
    if (d.life > 0.8) {
      scene.remove(d.mesh);
      d.mesh.material.dispose();
      drops.splice(i, 1);
    }
  }

  // toucans
  for (const b of toucans) {
    b.mixer.update(dt);
    const a = b.phase + t * b.speed;
    const p = new THREE.Vector3(b.center[0] + Math.cos(a) * b.radius, b.center[1] + 0.3 * Math.sin(t * 1.3 + b.phase), b.center[2] + Math.sin(a) * b.radius);
    const ahead = new THREE.Vector3(b.center[0] + Math.cos(a + 0.05 * Math.sign(b.speed)) * b.radius, p.y, b.center[2] + Math.sin(a + 0.05 * Math.sign(b.speed)) * b.radius);
    b.object.position.copy(p);
    b.object.lookAt(ahead);
    b.object.rotateZ(0.35 * Math.sign(b.speed)); // bank into the turn
  }

  // dragonflies: darting figure-of-eights with the odd hover
  for (const d of dragonflies) {
    const k = t * 0.8 + d.phase;
    const hover = 0.5 + 0.5 * Math.sin(k * 0.37);
    const p = d.center.clone().add(new THREE.Vector3(Math.sin(k) * 2.2, 0.35 * Math.sin(k * 2.3), Math.sin(k * 2) * 1.1).multiplyScalar(0.4 + 0.6 * hover));
    d.object.position.copy(p);
    const v = p.clone().sub(d.last);
    if (v.lengthSq() > 1e-6) d.object.lookAt(p.clone().add(v.setY(0)));
    d.last.copy(p);
    const flap = 0.55 * Math.sin(t * 55 + d.phase);
    for (const w of d.wings) {
      w.bone.quaternion.setFromAxisAngle(w.axis, w.sign * flap).multiply(w.rest);
    }
  }

  // turtle
  turtle.mixer.update(turtle.hiding > 0 ? 0 : dt);
  if (turtle.hiding > 0) {
    turtle.hiding -= dt;
  } else {
    turtle.x += turtle.dir * dt * 0.22;
    if (Math.abs(turtle.x) > 5) turtle.dir *= -1;
  }
  const tz = 4.1;
  turtle.object.position.set(turtle.x, heightAt(turtle.x, tz), tz);
  turtle.object.lookAt(turtle.x + turtle.dir, turtle.object.position.y, tz);
  turtle.object.scale.setScalar(turtle.hiding > 0 ? 0.75 * (1 - 0.12 * Math.min(1, turtle.hiding)) : 0.75);

  // snake
  snake.mixer.update(dt);
  if (!snake.busy) snake.s += dt * 0.16;
  const sp = snakePath(snake.s);
  snake.object.position.copy(sp);
  snake.object.lookAt(snakePath(snake.s + 0.05).setY(sp.y));
  snake.object.up.copy(up);

  controls.update();
  renderer.render(scene, camera);
});
