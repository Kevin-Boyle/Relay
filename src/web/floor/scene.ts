import CameraControls from 'camera-controls';
import * as THREE from 'three';
import {
  ACCEPT,
  type Floor,
  type Link,
  type Measures,
  type Station,
  type Token,
} from './layout.ts';

/** This file draws the floor that layout.ts made. It decides nothing about the work. */

export interface Look extends Measures {
  token: { size: number; subtaskSize: number };
  moveSeconds: number;
  colours: {
    ground: string;
    station: string;
    stationStopped: string;
    edge: string;
    path: string;
    desk: string;
    ink: string;
    soft: string;
    person: string;
    agent: string;
    attention: string;
    accept: string;
    items: string[];
  };
}

export interface FloorScene {
  update(floor: Floor): void;
  select(key: string | null): void;
  /** Turns the camera to one token. */
  focus(key: string): void;
  /** Shows the whole floor. */
  whole(): void;
  dispose(): void;
}

CameraControls.install({ THREE });

const DESK_HEIGHT = 0.5;
const FADE_SECONDS = 0.35;

interface Thing {
  token: Token;
  group: THREE.Group;
  crate: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  beacon: THREE.Mesh;
  figure: THREE.Group | null;
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Seconds since the move began. */
  moved: number;
  /** Seconds since the token left the floor, or null while it is there. */
  gone: number | null;
}

function labelTexture(lines: { text: string; bold?: boolean; colour: string }[]) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const size = 44;
  const font = (bold?: boolean) =>
    `${bold ? 600 : 400} ${size}px 'IBM Plex Sans', system-ui, sans-serif`;
  const widths = lines.map((line) => {
    context.font = font(line.bold);
    return context.measureText(line.text).width;
  });
  canvas.width = Math.ceil(Math.max(...widths)) + 24;
  canvas.height = lines.length * size * 1.3 + 12;
  lines.forEach((line, i) => {
    context.font = font(line.bold);
    context.fillStyle = line.colour;
    context.textBaseline = 'top';
    context.textAlign = 'center';
    context.fillText(line.text, canvas.width / 2, 6 + i * size * 1.3);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, ratio: canvas.width / canvas.height };
}

/** A text that turns to the camera. */
function label(lines: { text: string; bold?: boolean; colour: string }[], height: number) {
  const { texture, ratio } = labelTexture(lines);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(height * ratio, height, 1);
  return sprite;
}

/** A text that lies on the floor. It hides nothing that stands behind it. */
function sign(lines: { text: string; bold?: boolean; colour: string }[], height: number) {
  const { texture, ratio } = labelTexture(lines);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(height * ratio, height), material);
  mesh.rotation.x = -Math.PI / 2 + 0.35;
  return mesh;
}

/** Frees the memory of the graphics card for all that is below the object. */
function free(object: THREE.Object3D) {
  object.traverse((one) => {
    const { geometry, material } = one as THREE.Mesh;
    geometry?.dispose();
    for (const each of Array.isArray(material) ? material : material ? [material] : []) {
      (each as THREE.SpriteMaterial).map?.dispose();
      each.dispose();
    }
  });
  object.removeFromParent();
}

export function makeScene(
  container: HTMLElement,
  look: Look,
  on: { pick(key: string | null): void },
): FloorScene {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const canvas = renderer.domElement;
  // The list beside the picture has the same content as text, so the picture is hidden from a reader.
  canvas.setAttribute('aria-hidden', 'true');
  container.append(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(look.colours.ground);
  const camera = new THREE.PerspectiveCamera(32, 1, 1, 600);
  const controls = new CameraControls(camera, canvas);
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = 1.4;
  controls.minDistance = 8;
  controls.maxDistance = 220;
  controls.dollyToCursor = true;
  controls.smoothTime = calm ? 0 : 0.25;

  scene.add(new THREE.HemisphereLight('#ffffff', '#cfd6dd', 1.6));
  const sun = new THREE.DirectionalLight('#ffffff', 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1000, 1000),
    new THREE.MeshStandardMaterial({ color: look.colours.ground, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const fixed = new THREE.Group();
  const moving = new THREE.Group();
  const lines = new THREE.Group();
  scene.add(fixed, moving, lines);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 0.95, 40),
    new THREE.MeshBasicMaterial({ color: look.colours.ink, side: THREE.DoubleSide }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);

  let stations = new Map<string, Station>();
  let shape = '';
  let bounds = new THREE.Box3();
  const things = new Map<string, Thing>();
  let links: { link: Link; mesh: THREE.Mesh | null; ends: string }[] = [];
  let selected: string | null = null;
  let hovered: string | null = null;

  const itemColour = (n: number) => look.colours.items[n % look.colours.items.length]!;

  function whole(move = !calm) {
    // The camera looks from the front and a little from the left, so the route reads from left to right.
    controls.rotateTo(-0.16, 0.9, move);
    const middle = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    // The floor is flat and wide, so its width and the form of the window give the distance.
    const radius = Math.max(size.x / 2 / Math.max(camera.aspect, 0.4), size.z / 2) + 2;
    controls.fitToSphere(new THREE.Sphere(middle, radius), move);
  }

  function buildFixed(floor: Floor) {
    for (const child of [...fixed.children]) free(child);
    const { width, depth, height } = look.station;
    bounds = new THREE.Box3();
    for (const station of floor.stations) {
      const accept = station.id === ACCEPT;
      const colour = accept
        ? look.colours.accept
        : station.stopped
          ? look.colours.stationStopped
          : look.colours.station;
      const base = new THREE.Mesh(
        new THREE.BoxGeometry(width, height, depth),
        new THREE.MeshStandardMaterial({ color: colour, roughness: 0.9 }),
      );
      base.position.set(station.x, height / 2, station.z);
      base.receiveShadow = true;
      base.castShadow = true;
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(base.geometry),
        new THREE.LineBasicMaterial({ color: look.colours.edge }),
      );
      edge.position.copy(base.position);
      fixed.add(base, edge);
      for (const desk of station.desks) {
        const top = new THREE.Mesh(
          new THREE.BoxGeometry(2, DESK_HEIGHT, 1),
          new THREE.MeshStandardMaterial({ color: look.colours.desk, roughness: 0.8 }),
        );
        top.position.set(desk.x, height + DESK_HEIGHT / 2, desk.z);
        top.castShadow = true;
        top.receiveShadow = true;
        fixed.add(top);
      }
      const name = sign(
        [
          { text: station.name, bold: true, colour: look.colours.ink },
          {
            text: station.stopped ? 'Stopped' : station.line,
            colour: station.stopped ? look.colours.attention : look.colours.soft,
          },
        ],
        2.4,
      );
      name.position.set(station.x, 0.6, station.z - depth / 2 - 1.6);
      fixed.add(name);
      bounds.expandByPoint(new THREE.Vector3(station.x - width / 2, 0, station.z - depth / 2 - 3));
      bounds.expandByPoint(new THREE.Vector3(station.x + width / 2, 0, station.z + depth / 2 + 3));
    }
    const at = new Map(floor.stations.map((station) => [station.id, station]));
    const material = new THREE.MeshStandardMaterial({ color: look.colours.path, roughness: 1 });
    for (const path of floor.paths) {
      const a = at.get(path.from);
      const b = at.get(path.to);
      if (!a || !b) continue;
      const start = new THREE.Vector3(a.x, 0.03, a.z);
      const end = new THREE.Vector3(b.x, 0.03, b.z);
      const way = end.clone().sub(start);
      const length = way.length();
      const turn = Math.atan2(way.x, way.z);
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.7, length), material);
      strip.rotation.set(-Math.PI / 2, 0, turn);
      strip.position.copy(start).addScaledVector(way, 0.5);
      strip.receiveShadow = true;
      fixed.add(strip);
      // Arrows show the direction of the work.
      for (let n = 1; n * 3 < length - width / 2; n++) {
        if (n * 3 < width / 2 + 1) continue;
        const arrow = new THREE.Mesh(
          new THREE.ConeGeometry(0.42, 0.9, 3),
          new THREE.MeshStandardMaterial({ color: look.colours.soft, roughness: 1 }),
        );
        arrow.scale.z = 0.08;
        arrow.rotation.order = 'YXZ';
        arrow.rotation.set(Math.PI / 2, turn, 0);
        arrow.position.copy(start).addScaledVector(way.clone().normalize(), n * 3);
        arrow.position.y = 0.06;
        fixed.add(arrow);
      }
    }
    const middle = bounds.getCenter(new THREE.Vector3());
    const reach = Math.max(...bounds.getSize(new THREE.Vector3()).toArray()) / 2 + 10;
    sun.position.set(middle.x - reach * 0.5, reach * 1.4, middle.z + reach * 0.6);
    sun.target.position.copy(middle);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach });
    sun.shadow.camera.far = reach * 4;
    sun.shadow.camera.updateProjectionMatrix();
  }

  const sizeOf = (token: Token) => (token.subtask ? look.token.subtaskSize : look.token.size);

  function restOf(token: Token): THREE.Vector3 {
    const size = sizeOf(token);
    const onStation = token.zone === 'wait' || token.zone === 'accept';
    const onDesk =
      token.zone === 'desk' &&
      stations.get(token.station)?.desks.some((desk) => desk.x === token.x && desk.z === token.z);
    const floorHeight =
      token.zone === 'desk'
        ? look.station.height + (onDesk ? DESK_HEIGHT : 0)
        : onStation
          ? look.station.height
          : 0;
    // On a desk the box is at the right, so that it does not hide the figure behind the desk.
    return new THREE.Vector3(token.x + (onDesk ? 0.45 : 0), floorHeight + size / 2, token.z);
  }

  function figureOf(token: Token): THREE.Group | null {
    if (!token.holder || token.holder.kind === 'rule') return null;
    const group = new THREE.Group();
    const agent = token.holder.kind === 'agent';
    const material = new THREE.MeshStandardMaterial({
      color: agent ? look.colours.agent : look.colours.person,
      roughness: 0.7,
    });
    // A person is round and an agent has corners, as the marks on the other pages.
    const body = new THREE.Mesh(
      agent ? new THREE.BoxGeometry(0.6, 0.9, 0.5) : new THREE.CapsuleGeometry(0.3, 0.6, 4, 12),
      material,
    );
    body.position.y = 0.6;
    const head = new THREE.Mesh(
      agent ? new THREE.BoxGeometry(0.42, 0.42, 0.42) : new THREE.SphereGeometry(0.24, 16, 12),
      material,
    );
    head.position.y = 1.45;
    body.castShadow = true;
    head.castShadow = true;
    group.add(body, head);
    group.scale.setScalar(1.25);
    return group;
  }

  function makeThing(token: Token): Thing {
    const size = sizeOf(token);
    const group = new THREE.Group();
    const crate = new THREE.Mesh(
      new THREE.BoxGeometry(size, size, size),
      new THREE.MeshStandardMaterial({ color: itemColour(token.colour), roughness: 0.6 }),
    );
    crate.castShadow = true;
    crate.userData.key = token.key;
    const name = label([{ text: token.item, bold: true, colour: look.colours.ink }], 0.55);
    name.position.y = size / 2 + 0.5;
    const beacon = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28),
      new THREE.MeshStandardMaterial({
        color: look.colours.attention,
        emissive: look.colours.attention,
        emissiveIntensity: 0.5,
      }),
    );
    beacon.position.y = size / 2 + 1.3;
    group.add(crate, name, beacon);
    moving.add(group);
    const to = restOf(token);
    const origin = stations.get(token.from[0] ?? '');
    const from = origin && !calm ? new THREE.Vector3(origin.x, to.y, origin.z) : to.clone();
    group.position.copy(from);
    return { token, group, crate, beacon, figure: null, from, to, moved: 0, gone: null };
  }

  function dress(thing: Thing, token: Token) {
    thing.token = token;
    thing.beacon.visible = token.attention;
    const holder = token.holder ? `${token.holder.kind} ${token.holder.id}` : '';
    if (thing.figure?.userData.holder !== holder) {
      if (thing.figure) free(thing.figure);
      thing.figure = figureOf(token);
      if (thing.figure) {
        thing.figure.userData.holder = holder;
        moving.add(thing.figure);
      }
    }
  }

  function update(floor: Floor) {
    stations = new Map(floor.stations.map((station) => [station.id, station]));
    const next = JSON.stringify([floor.stations, floor.paths]);
    if (next !== shape) {
      const first = shape === '';
      shape = next;
      buildFixed(floor);
      if (first) whole(false);
    }
    const here = new Set(floor.tokens.map((token) => token.key));
    for (const [key, thing] of things) {
      if (!here.has(key) && thing.gone === null) thing.gone = 0;
    }
    for (const token of floor.tokens) {
      let thing = things.get(token.key);
      if (thing && thing.gone !== null) {
        free(thing.group);
        if (thing.figure) free(thing.figure);
        thing = undefined;
      }
      if (!thing) {
        thing = makeThing(token);
        things.set(token.key, thing);
      }
      const to = restOf(token);
      if (!to.equals(thing.to)) {
        thing.from = thing.group.position.clone();
        thing.to = to;
        thing.moved = 0;
      }
      dress(thing, token);
    }
    for (const { mesh } of links) if (mesh) free(mesh);
    links = floor.links.map((link) => ({ link, mesh: null, ends: '' }));
    container.dataset.tokens = String(floor.tokens.length);
  }

  function drawLinks() {
    for (const entry of links) {
      const a = things.get(entry.link.a);
      const b = things.get(entry.link.b);
      if (!a || !b) continue;
      const ends = [...a.group.position.toArray(), ...b.group.position.toArray()].join(' ');
      if (ends === entry.ends) continue;
      entry.ends = ends;
      if (entry.mesh) free(entry.mesh);
      const top = a.group.position.clone().lerp(b.group.position, 0.5);
      const subtask = entry.link.kind === 'subtask';
      top.y += subtask ? 2.2 : 3.4;
      const curve = new THREE.QuadraticBezierCurve3(a.group.position, top, b.group.position);
      entry.mesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 32, subtask ? 0.05 : 0.08, 6),
        new THREE.MeshStandardMaterial({
          color: itemColour(entry.link.colour),
          transparent: true,
          opacity: subtask ? 0.55 : 0.8,
        }),
      );
      lines.add(entry.mesh);
    }
  }

  const timer = new THREE.Timer();
  let frame = 0;
  let size = '';
  function draw(time: number) {
    frame = requestAnimationFrame(draw);
    const { clientWidth, clientHeight } = container;
    if (clientWidth === 0 || clientHeight === 0) return;
    if (size !== `${clientWidth} ${clientHeight}`) {
      const first = size === '';
      size = `${clientWidth} ${clientHeight}`;
      renderer.setSize(clientWidth, clientHeight);
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
      if (first) whole(false);
    }
    timer.update(time);
    const passed = Math.min(timer.getDelta(), 0.1);
    for (const [key, thing] of things) {
      if (thing.gone !== null) {
        thing.gone += passed;
        const left = calm ? 0 : Math.max(0, 1 - thing.gone / FADE_SECONDS);
        thing.group.scale.setScalar(left);
        if (thing.figure) thing.figure.visible = false;
        if (left === 0) {
          free(thing.group);
          if (thing.figure) free(thing.figure);
          things.delete(key);
        }
        continue;
      }
      thing.moved += passed;
      const part = calm ? 1 : Math.min(1, thing.moved / look.moveSeconds);
      // Slow at both ends, so that the eye can follow the token.
      const eased = part * part * (3 - 2 * part);
      thing.group.position.lerpVectors(thing.from, thing.to, eased);
      if (thing.token.attention && !calm) {
        thing.beacon.position.y = sizeOf(thing.token) / 2 + 1.3 + Math.sin(time / 300) * 0.12;
        thing.beacon.rotation.y = time / 600;
      }
      if (thing.figure) {
        thing.figure.visible = part === 1;
        thing.figure.position.set(thing.to.x - 0.9, look.station.height, thing.to.z - 0.95);
      }
      const lit = key === hovered || key === selected;
      thing.crate.material.emissive.set(lit ? '#ffffff' : '#000000');
      thing.crate.material.emissiveIntensity = lit ? 0.07 : 0;
    }
    const chosen = selected ? things.get(selected) : undefined;
    ring.visible = chosen !== undefined && chosen.gone === null;
    if (chosen)
      ring.position.set(
        chosen.group.position.x,
        chosen.group.position.y - sizeOf(chosen.token) / 2 + 0.03,
        chosen.group.position.z,
      );
    drawLinks();
    controls.update(passed);
    renderer.render(scene, camera);
    container.dataset.drawn = '1';
  }
  frame = requestAnimationFrame(draw);

  const ray = new THREE.Raycaster();
  const keyAt = (event: PointerEvent): string | null => {
    const box = canvas.getBoundingClientRect();
    const point = new THREE.Vector2(
      ((event.clientX - box.left) / box.width) * 2 - 1,
      -((event.clientY - box.top) / box.height) * 2 + 1,
    );
    ray.setFromCamera(point, camera);
    const crates = [...things.values()].filter((one) => one.gone === null).map((one) => one.crate);
    return (ray.intersectObjects(crates, false)[0]?.object.userData.key as string) ?? null;
  };
  let down: { x: number; y: number } | null = null;
  const onMove = (event: PointerEvent) => {
    hovered = keyAt(event);
    canvas.style.cursor = hovered ? 'pointer' : 'grab';
  };
  const onDown = (event: PointerEvent) => {
    down = { x: event.clientX, y: event.clientY };
  };
  const onUp = (event: PointerEvent) => {
    // A drag turns the camera. Only a click without a drag chooses a token.
    const still = down && Math.hypot(event.clientX - down.x, event.clientY - down.y) < 5;
    down = null;
    if (still) on.pick(keyAt(event));
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);

  return {
    update,
    whole,
    select(key) {
      selected = key;
    },
    focus(key) {
      const thing = things.get(key);
      if (!thing) return;
      const { x, z } = thing.to;
      controls.setLookAt(x - 5, 20, z + 27, x, 0.5, z, !calm);
    },
    dispose() {
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      controls.dispose();
      free(scene);
      renderer.dispose();
      canvas.remove();
    },
  };
}
