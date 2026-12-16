import * as THREE from 'three';

const DAY_COLORS = {
  1: 0xff7a1a,
  2: 0x00c2ff,
  3: 0x2ee59d,
};

/**
 * Builds a sleek terrain-hugging flat 3D ribbon mesh along a polyline of world points.
 * Wide enough to read clearly from 8 km overview, yet flat enough (<2 m thick)
 * that close-up views of 3D refuges are never obstructed.
 */
function buildFlatRibbonGeometry(points, halfWidth, heightOffset = 2.4) {
  const n = points.length;
  const positions = new Float32Array(n * 2 * 3);
  const indices = [];
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3();

  for (let i = 0; i < n; i++) {
    const pPrev = points[Math.max(0, i - 1)];
    const pNext = points[Math.min(n - 1, i + 1)];
    dir.subVectors(pNext, pPrev);
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
    dir.normalize();
    side.crossVectors(up, dir).normalize().multiplyScalar(halfWidth);

    const p = points[i];
    const idxL = i * 6;
    const idxR = idxL + 3;
    positions[idxL] = p.x - side.x;
    positions[idxL + 1] = p.y + heightOffset;
    positions[idxL + 2] = p.z - side.z;

    positions[idxR] = p.x + side.x;
    positions[idxR + 1] = p.y + heightOffset;
    positions[idxR + 2] = p.z + side.z;

    if (i < n - 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class GredosTrail {
  constructor(terrain, data) {
    this.terrain = terrain;
    this.data = data;
    this.track = data.track;
    this.totalKm = this.track[this.track.length - 1].km || data.meta.totalDistKm;
    this.group = new THREE.Group();
    this.dayMeshes = { 1: [], 2: [], 3: [] };
    this.activeDay = 0; // 0 = all

    this._buildRoutes();
    this._buildHikerBeacon();
  }

  _buildRoutes() {
    for (const d of [1, 2, 3]) {
      for (const m of this.dayMeshes[d]) {
        this.group.remove(m);
        m.geometry.dispose();
        m.material.dispose();
      }
      this.dayMeshes[d] = [];
    }

    for (const dayInfo of this.data.days) {
      const rawPts = [];
      for (let i = dayInfo.startIdx; i <= dayInfo.endIdx; i++) {
        const p = this.track[i];
        rawPts.push(new THREE.Vector3(p.x, this.terrain.getYAt(p.x, p.z), p.z));
      }

      // Densify points slightly and re-sample exact DEM height so ribbon hugs every ridge & gully smoothly
      const curve = new THREE.CatmullRomCurve3(rawPts, false, 'centripetal', 0.2);
      const samples = Math.min(720, Math.max(220, rawPts.length * 2));
      const dense = [];
      for (let s = 0; s <= samples; s++) {
        const pt = curve.getPoint(s / samples);
        pt.y = this.terrain.getYAt(pt.x, pt.z);
        dense.push(pt);
      }

      // Dark high-contrast casing underneath (readable on bright snow!)
      const casingGeo = buildFlatRibbonGeometry(dense, 9.5, 1.8);
      const casingMat = new THREE.MeshBasicMaterial({
        color: 0x07101d,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const casing = new THREE.Mesh(casingGeo, casingMat);
      this.group.add(casing);

      // Vibrant colored trail core ribbon
      const coreGeo = buildFlatRibbonGeometry(dense, 5.5, 2.5);
      const coreMat = new THREE.MeshBasicMaterial({
        color: DAY_COLORS[dayInfo.day],
        transparent: true,
        opacity: 0.98,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      });
      const core = new THREE.Mesh(coreGeo, coreMat);
      this.group.add(core);

      this.dayMeshes[dayInfo.day].push(casing, core);
    }

    this.setActiveDay(this.activeDay);
  }

  _buildHikerBeacon() {
    this.beacon = new THREE.Group();

    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(11, 18, 18),
      new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    orb.position.y = 18;
    this.beacon.add(orb);

    this.beaconRing = new THREE.Mesh(
      new THREE.RingGeometry(15, 24, 28),
      new THREE.MeshBasicMaterial({ color: 0x00c2ff, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
    );
    this.beaconRing.rotation.x = -Math.PI / 2;
    this.beaconRing.position.y = 6;
    this.beacon.add(this.beaconRing);

    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.8, 4.2, 95, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.25,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    beam.position.y = 55;
    this.beacon.add(beam);

    this.group.add(this.beacon);
    this.setBeaconAtProgress(0);
  }

  refreshHeights() {
    this._buildRoutes();
  }

  setActiveDay(dayNum) {
    this.activeDay = dayNum;
    for (const d of [1, 2, 3]) {
      const [casing, core] = this.dayMeshes[d];
      if (!casing || !core) continue;
      const focused = dayNum === 0 || dayNum === d;
      core.material.opacity = focused ? 0.98 : 0.22;
      casing.material.opacity = focused ? 0.78 : 0.14;
    }
  }

  progressForTrackIdx(idx) {
    const i = Math.max(0, Math.min(this.track.length - 1, idx));
    return this.track[i].km / this.totalKm;
  }

  sampleAtProgress(t) {
    const clamped = THREE.MathUtils.clamp(t, 0, 1);
    const targetKm = clamped * this.totalKm;

    // Binary search by exact cumulative km so hitbox & flythrough speed are 100% linear in distance!
    let lo = 0;
    let hi = this.track.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.track[mid].km <= targetKm) lo = mid;
      else hi = mid;
    }
    const i0 = lo;
    const i1 = Math.min(this.track.length - 1, lo + 1);
    const a = this.track[i0];
    const b = this.track[i1];
    const segKm = Math.max(1e-6, b.km - a.km);
    const frac = THREE.MathUtils.clamp((targetKm - a.km) / segKm, 0, 1);

    const x = THREE.MathUtils.lerp(a.x, b.x, frac);
    const z = THREE.MathUtils.lerp(a.z, b.z, frac);
    const ele = THREE.MathUtils.lerp(a.ele, b.ele, frac);
    const y = this.terrain.getYAt(x, z);
    const km = targetKm;
    const grade = THREE.MathUtils.lerp(a.grade, b.grade, frac);
    const day = a.day;

    // Lookahead ~220m ahead by distance for smooth camera heading
    const lookKm = Math.min(this.totalKm, targetKm + 0.22);
    let li = i1;
    while (li < this.track.length - 1 && this.track[li].km < lookKm) li++;
    const pB = this.track[li];
    const tx = pB.x - x;
    const tz = pB.z - z;
    const ty = this.terrain.getYAt(pB.x, pB.z) - y;
    const tangent = new THREE.Vector3(tx, ty, tz);
    if (tangent.lengthSq() < 1e-4) tangent.set(0, 0, 1);
    tangent.normalize();

    return { x, y, z, ele, km, grade, day, tangent, index: i0 };
  }

  setBeaconAtProgress(t) {
    const s = this.sampleAtProgress(t);
    this.beacon.position.set(s.x, s.y, s.z);
    const col = DAY_COLORS[s.day] || 0x00c2ff;
    this.beaconRing.material.color.setHex(col);
    return s;
  }

  update(elapsed, cameraPos) {
    const dist = cameraPos.distanceTo(this.beacon.position);
    const sc = THREE.MathUtils.clamp(dist / 2400, 0.22, 1.3);
    this.beacon.scale.setScalar(sc);
    const pulse = 1.0 + Math.sin(elapsed * 4.0) * 0.22;
    this.beaconRing.scale.set(pulse, pulse, 1);
  }
}
