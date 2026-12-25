import * as THREE from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {find, type BuildingId, type Sim, type Zone} from './sim';

/*
 * The city is a drawing of the simulation and never decides anything itself.
 * West to east: the mainland (visitors, CDN, load balancer), then one island per zone,
 * each with four server plots, a cache and a database. A bridge joins the two databases.
 */

const C = {
  sea: 0x2a7f9e, sand: 0xd9b98a, grass: 0x6f9f86, road: 0x3b4749, mark: 0xd8d2bd,
  wall: '#efe0c4', glass: '#48616a', lit: '#ffce73', trunk: 0x6b4f3a, tree: 0x3f6e58,
  coral: 0xe9724c, teal: 0x2f8f8b, cream: 0xf3e8d2, dead: 0x4b5254,
};
const SERVER_X = [3, 9, 15, 21];
const side = (z: Zone) => (z === 'A' ? -1 : 1);
const v = (x: number, z: number) => new THREE.Vector3(x, 0, z);

type Kind = 'car' | 'lost';
type Car = {path: THREE.Vector3[]; lengths: number[]; total: number; at: number; speed: number; kind: Kind; end: number; dying: number; tint: number};
type Building = {id: BuildingId; group: THREE.Group; mats: THREE.MeshStandardMaterial[]; glow: number[]; colors: THREE.Color[]; top: number; rise: number; tilt: number; zone: Zone | null};

/** Lit windows drawn once and shared; every building gets its own material so it can go dark alone. */
function windows(cols: number, rows: number, seed: number) {
  const make = (lit: boolean) => {
    const c = document.createElement('canvas');
    c.width = cols * 16;
    c.height = rows * 20;
    const g = c.getContext('2d')!;
    g.fillStyle = lit ? '#000' : C.wall;
    g.fillRect(0, 0, c.width, c.height);
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        const on = (x * 7 + y * 13 + seed * 5) % 5 < 3;
        if (lit && !on) continue;
        g.fillStyle = lit ? C.lit : C.glass;
        g.fillRect(x * 16 + 4, y * 20 + 5, 8, 11);
      }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {map: make(false), emissiveMap: make(true)};
}

export class City {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 1, 400);
  private controls: OrbitControls;
  private buildings = new Map<BuildingId, Building>();
  private cars: Car[] = [];
  private carMesh: THREE.InstancedMesh;
  private puffs: {mesh: THREE.Mesh; life: number}[] = [];
  private beam = new THREE.Group();
  private land: Record<Zone, THREE.MeshStandardMaterial[]> = {A: [], B: []};
  private houses: Record<Zone, THREE.MeshStandardMaterial | null> = {A: null, B: null};
  private debt = 0;
  private lane = 1;
  private upright: boolean | null = null;
  private puffDebt = 0;
  private pick = new THREE.Raycaster();
  private tmp = new THREE.Object3D();
  private color = new THREE.Color();
  private pos = new THREE.Vector3();
  private dir = new THREE.Vector3();

  constructor(private host: HTMLElement, private calm: boolean) {
    this.renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    host.prepend(this.renderer.domElement);
    this.scene.background = new THREE.Color(C.sea);

    this.scene.add(new THREE.HemisphereLight(0xffdcc0, 0x24535c, 1.35));
    const sun = new THREE.DirectionalLight(0xffb478, 3.1);
    sun.position.set(-46, 34, 26);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, {left: -52, right: 52, top: 40, bottom: -40, near: 1, far: 140});
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.05;
    this.scene.add(sun);

    this.ground();
    this.roads();
    this.decor();
    this.build();

    const body = new THREE.BoxGeometry(1.15, 0.5, 0.62);
    body.translate(0, 0.42, 0);
    this.carMesh = new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({roughness: 0.5, emissive: 0xffffff, emissiveIntensity: 0.12}), 520);
    this.carMesh.frustumCulled = false;
    this.carMesh.count = 0;
    this.carMesh.setColorAt(0, this.color.set(0xffffff));
    this.scene.add(this.carMesh);

    for (let i = 0; i < 36; i++) {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.7, 10, 8), new THREE.MeshStandardMaterial({color: 0x59605f, transparent: true, opacity: 0, roughness: 1}));
      mesh.visible = false;
      this.scene.add(mesh);
      this.puffs.push({mesh, life: 0});
    }

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, {enablePan: false, enableDamping: true, minPolarAngle: 0.45, maxPolarAngle: 1.15, minAzimuthAngle: -0.7, maxAzimuthAngle: 0.7});
    this.controls.target.set(-3, 0, 0);
    this.resize();
  }

  private solid(color: number, more: THREE.MeshStandardMaterialParameters = {}) {
    return new THREE.MeshStandardMaterial({color, roughness: 0.9, ...more});
  }

  private slab(x0: number, x1: number, z0: number, z1: number, zone?: Zone) {
    const make = (grow: number, y: number, h: number, color: number) => {
      const r = 5 + grow;
      const [a, b, c, d] = [x0 - grow, x1 + grow, z0 - grow, z1 + grow];
      const s = new THREE.Shape();
      s.moveTo(a + r, c).lineTo(b - r, c).quadraticCurveTo(b, c, b, c + r).lineTo(b, d - r).quadraticCurveTo(b, d, b - r, d);
      s.lineTo(a + r, d).quadraticCurveTo(a, d, a, d - r).lineTo(a, c + r).quadraticCurveTo(a, c, a + r, c);
      const geo = new THREE.ExtrudeGeometry(s, {depth: h, bevelEnabled: false, curveSegments: 10});
      geo.rotateX(Math.PI / 2);
      const mat = this.solid(color);
      const m = new THREE.Mesh(geo, mat);
      m.position.y = y;
      m.receiveShadow = true;
      this.scene.add(m);
      if (zone) this.land[zone].push(mat);
    };
    make(1.1, -0.45, 1.6, C.sand);
    make(0, 0, 0.6, C.grass);
  }

  private ground() {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(500, 500), this.solid(C.sea, {roughness: 0.55}));
    sea.rotation.x = -Math.PI / 2;
    sea.position.y = -1.5;
    sea.receiveShadow = true;
    this.scene.add(sea);
    this.slab(-41, -8, -13, 13);
    this.slab(-2, 35, -24, -7, 'A');
    this.slab(-2, 35, 7, 24, 'B');
  }

  private strip(points: THREE.Vector3[], width = 2.6, y = 0.04) {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const len = a.distanceTo(b);
      const m = new THREE.Mesh(new THREE.BoxGeometry(len + width * 0.5, 0.12, width), this.solid(C.road, {roughness: 1}));
      m.position.copy(a).lerp(b, 0.5).setY(y);
      m.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
      m.receiveShadow = true;
      this.scene.add(m);
      for (let d = 1.4; d < len - 1; d += 2.6) {
        const dash = new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 0.11), this.solid(C.mark));
        dash.position.copy(a).lerp(b, d / len).setY(y + 0.075);
        dash.rotation.y = m.rotation.y;
        this.scene.add(dash);
      }
    }
  }

  private roads() {
    this.strip([v(-60, 0), v(-14, 0)], 3.4);
    for (const k of [-1, 1]) {
      this.strip([v(-14, 0), v(-6, k * 12), v(31, k * 12)], 3);
      for (const x of SERVER_X) this.strip([v(x, k * 12), v(x, k * 15.6)], 1.7, 0.03);
      this.strip([v(26.5, k * 12), v(26.5, k * 15.6)], 1.7, 0.03);
    }
    this.strip([v(31, -12), v(31, 12)], 2.6, 0.035);
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 0.14, 40), this.solid(C.road, {roughness: 1}));
    ring.position.set(-14, 0.05, 0);
    ring.receiveShadow = true;
    this.scene.add(ring);
  }

  private decor() {
    // A fixed pattern, so the city looks the same for everyone.
    let n = 11;
    const rnd = () => (n = (n * 16807) % 2147483647) / 2147483647;
    const trees: THREE.Vector3[] = [];
    const homes: Record<'M' | Zone, THREE.Vector3[]> = {M: [], A: [], B: []};
    const free = (p: THREE.Vector3, r: number) => [...trees, ...homes.M, ...homes.A, ...homes.B].every((q) => q.distanceTo(p) > r);
    const place = (list: THREE.Vector3[], count: number, x0: number, x1: number, z0: number, z1: number, r: number) => {
      for (let i = 0, tries = 0; i < count && tries < 400; tries++) {
        const p = v(x0 + rnd() * (x1 - x0), z0 + rnd() * (z1 - z0));
        if (!free(p, r)) continue;
        list.push(p);
        i++;
      }
    };
    place(homes.M, 13, -38, -19, 5, 11, 3.1);
    place(homes.M, 9, -38, -31, -11, -5, 3.1);
    place(homes.A, 9, 0, 27, -9.4, -8.6, 3);
    place(homes.B, 9, 0, 27, 8.6, 9.4, 3);
    place(trees, 34, -39, -20, 3.4, 12, 1.7);
    place(trees, 18, -39, -30, -12, -3.4, 1.7);
    place(trees, 16, -1, 33, -23.4, -21.6, 1.8);
    place(trees, 16, -1, 33, 21.6, 23.4, 1.8);

    const m = new THREE.Matrix4();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, at: THREE.Vector3[], y: number, size: (i: number) => number, tints?: number[]) => {
      const mesh = new THREE.InstancedMesh(geo, mat, at.length);
      at.forEach((p, i) => {
        const s = size(i);
        m.makeScale(s, s, s).setPosition(p.x, y * s, p.z);
        mesh.setMatrixAt(i, m);
        if (tints) mesh.setColorAt(i, this.color.set(tints[i % tints.length]));
      });
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    };
    const size = (i: number) => 0.8 + ((i * 37) % 10) / 22;
    add(new THREE.CylinderGeometry(0.13, 0.18, 1, 6), this.solid(C.trunk), trees, 0.5, size);
    add(new THREE.IcosahedronGeometry(0.95, 1), this.solid(C.tree, {flatShading: true}), trees, 1.6, size);

    const tex = windows(3, 2, 2);
    for (const key of ['M', 'A', 'B'] as const) {
      const walls = new THREE.MeshStandardMaterial({...tex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.9});
      if (key !== 'M') this.houses[key] = walls;
      add(new THREE.BoxGeometry(1.7, 1.3, 1.5), walls, homes[key], 0.65, size);
      const roof = new THREE.ConeGeometry(1.45, 0.95, 4);
      roof.rotateY(Math.PI / 4);
      add(roof, this.solid(0xffffff, {flatShading: true}), homes[key], 1.77, size, [0xd9694a, 0xc9573c, 0x3d8482, 0xe39a5b]);
    }
  }

  private add(id: BuildingId, at: THREE.Vector3, top: number, zone: Zone | null, parts: [THREE.BufferGeometry, THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[], number, number?, number?][]) {
    const group = new THREE.Group();
    group.position.copy(at);
    const mats: THREE.MeshStandardMaterial[] = [];
    for (const [geo, mat, y, x = 0, z = 0] of parts) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.id = id;
      group.add(mesh);
      mats.push(...[mat].flat());
    }
    this.scene.add(group);
    const unique = [...new Set(mats)];
    this.buildings.set(id, {id, group, mats: unique, glow: unique.map((m) => m.emissiveIntensity), colors: unique.map((m) => m.color.clone()), top, rise: 0, tilt: 0, zone});
    // The plot stays visible when nothing is built on it.
    const plot = new THREE.Mesh(new THREE.BoxGeometry(4.3, 0.1, 4.3), this.solid(0x8fa28c));
    plot.position.set(at.x, 0.02, at.z);
    plot.receiveShadow = true;
    this.scene.add(plot);
  }

  private tower(w: number, h: number, d: number, cols: number, rows: number, seed: number): [THREE.BufferGeometry, THREE.MeshStandardMaterial[], number] {
    const walls = new THREE.MeshStandardMaterial({...windows(cols, rows, seed), emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.8});
    const roof = this.solid(0xc9b897);
    return [new THREE.BoxGeometry(w, h, d), [walls, walls, roof, roof, walls, walls], h / 2];
  }

  private build() {
    const lamp = (color: number, power = 1.4) => this.solid(color, {emissive: color, emissiveIntensity: power});
    // CDN: a radio tower that answers people near the city gate.
    this.add('cdn', v(-26, -5.6), 12.4, null, [
      [new THREE.CylinderGeometry(1.5, 2, 3, 10), this.solid(C.cream), 1.5],
      [new THREE.CylinderGeometry(0.45, 0.95, 7, 10), this.solid(C.coral), 6.5],
      [new THREE.CylinderGeometry(1.7, 1.2, 1.1, 14), lamp(0xffce73, 1), 9.6],
      [new THREE.CylinderGeometry(0.08, 0.16, 2.2, 6), this.solid(C.cream), 11.2],
    ]);
    // Load balancer: the control tower on the roundabout.
    this.add('lb', v(-14, 0), 7.4, null, [
      [new THREE.CylinderGeometry(2.3, 2.5, 0.7, 24), this.solid(C.teal), 0.35],
      [new THREE.CylinderGeometry(0.75, 1.1, 4.2, 14), this.solid(C.cream), 2.7],
      [new THREE.CylinderGeometry(1.75, 1.15, 1.35, 16), lamp(0xffce73, 0.9), 5.3],
      [new THREE.CylinderGeometry(1.95, 1.95, 0.35, 16), this.solid(C.teal), 6.1],
    ]);
    for (const zone of ['A', 'B'] as Zone[]) {
      const k = side(zone);
      SERVER_X.forEach((x, slot) => {
        const id = `s${(zone === 'A' ? 0 : 4) + slot}` as BuildingId;
        const h = [8.4, 7, 9.2, 7.6][slot];
        this.add(id, v(x, k * 18), h + 0.8, zone, [this.tower(3.3, h, 3.3, 4, Math.round(h * 0.95), slot + (zone === 'A' ? 0 : 3)), [new THREE.BoxGeometry(1.2, 0.7, 1.2), this.solid(0x9a8c72), h + 0.35, 0.6, 0.4]]);
      });
      this.add(zone === 'A' ? 'dbA' : 'dbB', v(31, k * 18), 6.6, zone, [
        ...[0, 1, 2].map((i): [THREE.BufferGeometry, THREE.MeshStandardMaterial, number] => [new THREE.CylinderGeometry(2.3, 2.3, 1.6, 28), this.solid(i % 2 ? C.cream : C.teal), 0.9 + i * 1.95]),
        ...[0, 1, 2].map((i): [THREE.BufferGeometry, THREE.MeshStandardMaterial, number] => [new THREE.CylinderGeometry(2.05, 2.05, 0.4, 28), lamp(0xffce73, 0.9), 1.85 + i * 1.95]),
      ]);
    }
    // Cache: a corner kiosk on each island. Both show the same cache.
    for (const k of [-1, 1]) {
      const id = (k < 0 ? 'cache' : 'cache2') as BuildingId;
      this.add(id, v(26.5, k * 18), 3.4, k < 0 ? 'A' : 'B', [
        [new THREE.BoxGeometry(2.9, 1.7, 2.6), this.solid(C.cream), 0.85],
        [new THREE.BoxGeometry(3.4, 0.35, 3.1), this.solid(C.coral), 1.9],
        [new THREE.BoxGeometry(2.2, 0.75, 0.1), lamp(0xffce73, 1.2), 0.95, 0, -k * 1.32],
        [new THREE.OctahedronGeometry(0.6), lamp(0xffce73, 0.9), 2.75],
      ]);
    }
    for (const a of [0, Math.PI]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.5, 9, 18, 1, true), new THREE.MeshBasicMaterial({color: 0xffe2a4, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false}));
      cone.rotation.z = Math.PI / 2;
      cone.position.x = 4.6;
      const arm = new THREE.Group();
      arm.rotation.y = a;
      arm.add(cone);
      this.beam.add(arm);
    }
    this.beam.position.set(-26, 9.7, -5.6);
    this.scene.add(this.beam);
  }

  resize() {
    const {clientWidth: w, clientHeight: h} = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    // Far enough back to hold the whole city, whatever shape the window is.
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const upright = w / h < 0.9;
    const [wide, tall] = upright ? [70, 96] : [80, 50];
    const dist = Math.max(wide / (2 * t * this.camera.aspect), tall / (2 * t)) + 6;
    // On a phone the numbers sit below the city, so draw it a little higher.
    if (upright) this.camera.setViewOffset(w, h, 0, h * 0.035, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (upright !== this.upright) {
      this.upright = upright;
      if (upright) dir.set(-1, 1.15, 0.22);
      else dir.set(-0.1, 0.86, 1);
      const middle = Math.atan2(dir.x, dir.z);
      this.controls.minAzimuthAngle = middle - 0.35;
      this.controls.maxAzimuthAngle = middle + 0.35;
    }
    this.camera.position.copy(this.controls.target).add(dir.setLength(dist));
    this.controls.minDistance = dist * 0.45;
    this.controls.maxDistance = dist * 1.1;
    this.controls.enabled = matchMedia('(pointer: fine)').matches;
    this.renderer.domElement.style.touchAction = this.controls.enabled ? 'none' : 'pan-y';
    this.controls.update();
  }

  /** The building under a point of the screen, if any. */
  at(x: number, y: number): BuildingId | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pick.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), this.camera);
    const shown = [...this.buildings.values()].filter((b) => b.rise > 0.3).map((b) => b.group);
    const id = this.pick.intersectObjects(shown, true)[0]?.object.userData.id as string | undefined;
    return id ? ((id === 'cache2' ? 'cache' : id) as BuildingId) : null;
  }

  /** Screen position just above a building, for its label. */
  anchor(id: BuildingId, out: {x: number; y: number}) {
    const b = this.buildings.get(id)!;
    this.pos.set(b.group.position.x, b.top * Math.max(0.35, b.rise), b.group.position.z).project(this.camera);
    out.x = ((this.pos.x + 1) / 2) * this.host.clientWidth;
    out.y = ((1 - this.pos.y) / 2) * this.host.clientHeight;
  }

  /** Screen position of a zone's name, on the grass beside its first server. */
  zoneAnchor(zone: Zone, out: {x: number; y: number}) {
    this.pos.set(-0.6, 0, side(zone) * 17).project(this.camera);
    out.x = ((this.pos.x + 1) / 2) * this.host.clientWidth;
    out.y = ((1 - this.pos.y) / 2) * this.host.clientHeight;
  }

  private send(points: THREE.Vector3[], kind: Kind, stop = 1) {
    if (this.cars.length >= 500) return;
    const lane = (this.lane = -this.lane) * 0.62;
    const path = points.map((p, i) => {
      const a = points[Math.max(0, i - 1)];
      const b = points[Math.min(points.length - 1, i + 1)];
      const d = this.dir.copy(b).sub(a).normalize();
      return new THREE.Vector3(p.x + d.z * lane, 0, p.z - d.x * lane);
    });
    const lengths = [0];
    for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + path[i].distanceTo(path[i - 1]));
    const total = lengths[lengths.length - 1];
    this.cars.push({path, lengths, total, at: 0, speed: 14, kind, end: total * stop, dying: 0, tint: Math.floor(Math.random() * 4)});
  }

  /** One car stands for a handful of requests, sent wherever the simulation sent them. */
  private spawn(sim: Sim) {
    const f = sim.now;
    if (f.demand <= 0) return;
    let r = Math.random() * f.demand;
    const gate = v(-46, 0);
    if ((r -= f.cdn) < 0) return this.send([gate, v(-26, 0), v(-26, -3.4)], 'car');
    if ((r -= f.failed.lb) < 0) return this.send([gate, v(-18.6, 0)], 'lost');
    const ring = [gate, v(-18, 0)];
    const open = sim.servers.map((s, i) => ({s, i})).filter(({s}) => s.status === 'up' && sim.power[s.zone]);
    const lostHere = f.failed.servers + f.failed.power;
    if ((r -= lostHere) < 0 || !open.length) {
      const zone: Zone = sim.guards.zone && Math.random() < 0.5 ? 'B' : 'A';
      return this.send([...ring, v(-12, side(zone) * 3.6), v(-6, side(zone) * 12), v(-1 + Math.random() * 3, side(zone) * 12)], 'lost');
    }
    const {s} = open[Math.floor(Math.random() * open.length)];
    const k = side(s.zone);
    const x = SERVER_X[s.slot];
    const toServer = [...ring, v(-12, k * 3.6), v(-6, k * 12), v(x, k * 12), v(x, k * 16)];
    this.send(toServer, 'car');
    if ((r -= f.cache) < 0) return this.send([v(x, k * 15.6), v(x, k * 12), v(26.5, k * 12), v(26.5, k * 16)], 'car');
    const home = side(sim.primary);
    const onward = [v(x, k * 15.6), v(x, k * 12), v(31, k * 12), ...(home === k ? [] : [v(31, home * 12)]), v(31, home * 15.2)];
    this.send(onward, (r -= f.database) < 0 ? 'car' : 'lost', 1);
  }

  frame(sim: Sim, dt: number) {
    // Buildings follow the simulation.
    for (const b of this.buildings.values()) {
      const p = find(sim, ((b.id as string) === 'cache2' ? 'cache' : b.id) as BuildingId);
      const hidden = p.status === 'empty' || ((b.id as string) === 'cache2' && !sim.guards.zone);
      const goal = hidden ? 0 : p.status === 'boot' ? Math.min(1, 0.15 + p.t / 2.6) : 1;
      b.rise += (goal - b.rise) * Math.min(1, dt * 7);
      b.group.visible = b.rise > 0.02;
      b.group.scale.set(Math.min(1, b.rise * 2), Math.max(0.001, b.rise), Math.min(1, b.rise * 2));
      const down = p.status === 'down';
      b.tilt += ((down ? 1 : 0) - b.tilt) * Math.min(1, dt * 6);
      b.group.rotation.z = b.tilt * 0.1;
      b.group.position.y = -b.tilt * 0.9;
      const powered = !b.zone || sim.power[b.zone];
      const alive = p.status === 'up' && powered;
      const server = /^s\d/.test(b.id);
      const standby = (b.id === 'dbA' || b.id === 'dbB') && sim.primary !== (b.id === 'dbA' ? 'A' : 'B');
      const heat = server && alive ? Math.min(1, Math.max(0, (sim.now.load - 0.8) / 0.25)) : 0;
      b.mats.forEach((m, i) => {
        const g = alive ? b.glow[i] * (standby ? 0.3 : server ? 0.45 + Math.min(1, sim.now.load) * 0.75 : 1) : 0;
        m.emissiveIntensity += (g - m.emissiveIntensity) * Math.min(1, dt * 9);
        this.color.copy(b.colors[i]);
        if (down) this.color.lerp(new THREE.Color(C.dead), 0.75);
        else if (!powered) this.color.multiplyScalar(0.38);
        else if (heat) this.color.lerp(new THREE.Color(0xff5a3c), heat * 0.6);
        m.color.lerp(this.color, Math.min(1, dt * 6));
      });
      if (down && !this.calm) {
        this.puffDebt += dt * 3;
        if (this.puffDebt > 1) {
          this.puffDebt = 0;
          const free = this.puffs.find((q) => q.life <= 0);
          if (free) {
            free.life = 1;
            free.mesh.position.set(b.group.position.x + Math.random() * 2 - 1, b.top * 0.8, b.group.position.z + Math.random() * 2 - 1);
          }
        }
      }
    }
    for (const zone of ['A', 'B'] as Zone[]) {
      const lit = sim.power[zone];
      this.land[zone].forEach((m, i) => m.color.lerp(this.color.set(i ? C.grass : C.sand).multiplyScalar(lit ? 1 : 0.3), Math.min(1, dt * 6)));
      const h = this.houses[zone]!;
      h.emissiveIntensity += ((lit ? 0.9 : 0) - h.emissiveIntensity) * Math.min(1, dt * 9);
      h.color.lerp(this.color.set(0xffffff).multiplyScalar(lit ? 1 : 0.35), Math.min(1, dt * 6));
    }
    for (const q of this.puffs) {
      q.life -= dt * 0.45;
      q.mesh.visible = q.life > 0;
      if (q.life <= 0) continue;
      q.mesh.position.y += dt * 2.6;
      q.mesh.position.x += dt * 0.7;
      q.mesh.scale.setScalar(0.6 + (1 - q.life) * 1.7);
      (q.mesh.material as THREE.MeshStandardMaterial).opacity = q.life * 0.7;
    }
    const cdnUp = sim.cdn.status === 'up';
    this.beam.visible = cdnUp;
    if (!this.calm) this.beam.rotation.y += dt * 0.7;

    // Cars. Their number grows with the traffic, more slowly than the traffic does.
    this.debt += dt * Math.min(13, 1 + Math.pow(sim.now.demand, 0.7) / 9);
    while (this.debt >= 1) {
      this.debt--;
      this.spawn(sim);
    }
    const tints = [0xfff0d0, 0xf2b134, 0x3fa7a0, 0x5b8fd6];
    let n = 0;
    this.cars = this.cars.filter((c) => {
      if (c.at < c.end) c.at = Math.min(c.end, c.at + c.speed * dt);
      else if (c.kind === 'car') return false;
      else if ((c.dying += dt / 1.1) >= 1) return false;
      let i = 1;
      while (i < c.lengths.length - 1 && c.lengths[i] < c.at) i++;
      const [a, b] = [c.path[i - 1], c.path[i]];
      const k = (c.at - c.lengths[i - 1]) / Math.max(0.001, c.lengths[i] - c.lengths[i - 1]);
      this.tmp.position.copy(a).lerp(b, k).setY(0.08 + (c.dying ? Math.sin(Math.min(1, c.dying * 2.5) * Math.PI) * 0.9 : 0));
      this.tmp.rotation.set(0, -Math.atan2(b.z - a.z, b.x - a.x) + c.dying * 2.4, 0);
      this.tmp.scale.setScalar(Math.min(1, c.at / 2 + 0.2, (c.end - c.at) / 1.2 + (c.kind === 'lost' ? 1 : 0.15)) * (c.dying > 0.6 ? (1 - c.dying) / 0.4 : 1) * (c.dying ? 1.3 : 1));
      this.tmp.updateMatrix();
      this.carMesh.setMatrixAt(n, this.tmp.matrix);
      const lost = c.kind === 'lost' && c.at > c.end - 5;
      this.carMesh.setColorAt(n, this.color.set(lost ? 0xff2d1a : tints[c.tint]));
      n++;
      return true;
    });
    this.carMesh.count = n;
    this.carMesh.instanceMatrix.needsUpdate = true;
    if (this.carMesh.instanceColor) this.carMesh.instanceColor.needsUpdate = true;

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
