import * as THREE from 'three';

function makeStoneTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#6f6c66';
  ctx.fillRect(0, 0, 256, 256);

  // Granite ashlar masonry blocks
  const rows = 10;
  const rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    let x = (r % 2) * -18;
    while (x < 256) {
      const w = 28 + ((r * 37 + x * 13) % 24);
      const shade = 92 + ((r * 23 + x * 7) % 42);
      const warm = ((r * 11 + x * 5) % 14) - 5;
      ctx.fillStyle = `rgb(${shade + warm}, ${shade + warm - 3}, ${shade - 8})`;
      ctx.fillRect(x + 1.5, r * rh + 1.5, w - 3, rh - 3);
      ctx.strokeStyle = 'rgba(32, 30, 28, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 1, r * rh + 1, w - 2, rh - 2);
      x += w;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeRoofTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3c434d';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? '#47505c' : '#373e48';
    ctx.fillRect(0, y, 256, 15);
    ctx.fillStyle = 'rgba(15,20,28,0.45)';
    ctx.fillRect(0, y + 14, 256, 2);
    for (let x = (y % 32 ? 12 : 0); x < 256; x += 24) {
      ctx.fillRect(x, y, 1.5, 16);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class GredosStructures {
  constructor(terrain, data) {
    this.terrain = terrain;
    this.data = data;
    this.group = new THREE.Group();
    this.items = []; // { obj, x, z, elev, baseScale, kind }
    this.roofSnowMeshes = [];
    this.windowMats = [];
    this.smokeParticles = [];
    this.waterMeshes = [];
    this.lagunaMat = null;
    this.cascadeParticles = null;

    this.stoneTex = makeStoneTexture();
    this.roofTex = makeRoofTexture();

    this._buildAll();
  }

  _materials() {
    const stone = new THREE.MeshStandardMaterial({
      map: this.stoneTex,
      roughness: 0.92,
      metalness: 0.04,
    });
    const darkStone = new THREE.MeshStandardMaterial({
      map: this.stoneTex,
      color: 0xb8b2a8,
      roughness: 0.95,
    });
    const roof = new THREE.MeshStandardMaterial({
      map: this.roofTex,
      roughness: 0.85,
      metalness: 0.08,
    });
    const terraRoof = new THREE.MeshStandardMaterial({
      map: this.roofTex,
      color: 0xa05a42,
      roughness: 0.88,
    });
    const wood = new THREE.MeshStandardMaterial({
      color: 0x5c3a21,
      roughness: 0.88,
    });
    const snowCap = new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      roughness: 0.65,
      metalness: 0.05,
      transparent: true,
      opacity: 0.0,
    });
    const win = new THREE.MeshStandardMaterial({
      color: 0x223044,
      emissive: 0xffb347,
      emissiveIntensity: 0.25,
      roughness: 0.25,
      metalness: 0.3,
    });
    this.windowMats.push(win);
    return { stone, darkStone, roof, terraRoof, wood, snowCap, win };
  }

  _createGableRoof(w, d, h, mat, snowMat) {
    const g = new THREE.Group();
    const shape = new THREE.Shape();
    shape.moveTo(-w * 0.56, 0);
    shape.lineTo(w * 0.56, 0);
    shape.lineTo(0, h);
    shape.closePath();

    const roofGeo = new THREE.ExtrudeGeometry(shape, { depth: d * 1.1, bevelEnabled: false });
    roofGeo.translate(0, 0, -d * 0.55);
    const roofMesh = new THREE.Mesh(roofGeo, mat);
    g.add(roofMesh);

    // Dynamic snow cap layer hugging the gable slopes
    const snowGeo = new THREE.ExtrudeGeometry(shape, { depth: d * 1.12, bevelEnabled: false });
    snowGeo.translate(0, 0.28, -d * 0.56);
    const snowMesh = new THREE.Mesh(snowGeo, snowMat.clone());
    snowMesh.scale.set(1.01, 1.0, 1.0);
    g.add(snowMesh);
    return { group: g, snowMesh };
  }

  _buildRegueroLlano(ref) {
    // Iconic 1961 2-story Gredos stone refuge (approx 16m x 10m footprint, real proportions)
    const m = this._materials();
    const g = new THREE.Group();

    // Stone foundation terrace (extends downward so it never floats on sloped ground!)
    const base = new THREE.Mesh(new THREE.BoxGeometry(22, 10, 16), m.darkStone);
    base.position.set(0, -4.5, 0);
    g.add(base);

    // Main two-story masonry body
    const body = new THREE.Mesh(new THREE.BoxGeometry(16, 7.2, 10), m.stone);
    body.position.set(0, 3.6, 0);
    g.add(body);

    // Side annex / entry porch
    const annex = new THREE.Mesh(new THREE.BoxGeometry(5.5, 4.4, 6.2), m.stone);
    annex.position.set(9.8, 2.2, 0.5);
    g.add(annex);

    // Steep pitched gable roof (terracotta-slate mountain roof)
    const { group: roofG, snowMesh } = this._createGableRoof(16.6, 10.6, 4.4, m.terraRoof, m.snowCap);
    roofG.position.set(0, 7.1, 0);
    g.add(roofG);
    this.roofSnowMeshes.push({ mesh: snowMesh, elev: ref.ele });

    const annexRoof = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.45, 7.2), m.terraRoof);
    annexRoof.position.set(9.8, 4.5, 0.5);
    annexRoof.rotation.z = -0.18;
    g.add(annexRoof);

    // Stone chimney + warm rising smoke wisps
    const chimney = new THREE.Mesh(new THREE.BoxGeometry(1.7, 4.8, 1.7), m.darkStone);
    chimney.position.set(-4.2, 10.4, -1.8);
    g.add(chimney);

    const smokeGeo = new THREE.SphereGeometry(0.9, 7, 7);
    const smokeMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.32, depthWrite: false });
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(smokeGeo, smokeMat.clone());
      p.position.set(-4.2, 13.2 + i * 2.2, -1.8);
      p.userData = { phase: i / 6, baseX: -4.2, baseY: 13.0, baseZ: -1.8 };
      g.add(p);
      this.smokeParticles.push(p);
    }

    // Wooden door + glowing mountain windows with shutters
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.8, 2.8, 0.35), m.wood);
    door.position.set(0, 1.4, 5.05);
    g.add(door);

    for (const rowY of [2.1, 5.2]) {
      for (const wx of [-5.2, -2.6, 2.6, 5.2]) {
        const w = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.4, 0.25), m.win);
        w.position.set(wx, rowY, 5.05);
        g.add(w);
        const wBack = w.clone();
        wBack.position.z = -5.05;
        g.add(wBack);
      }
    }

    // Stone perimeter wall + trail wooden sign
    const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 3.2, 6), m.wood);
    signPost.position.set(-9.5, 1.6, 5.5);
    g.add(signPost);

    return g;
  }

  _buildElola(ref) {
    // Refugio Laguna Grande (Elola): Alpine stone-and-slate lodge with rooftop solar panels & bivouac rings
    const m = this._materials();
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.BoxGeometry(24, 12, 16), m.darkStone);
    base.position.set(0, -5.5, 0);
    g.add(base);

    const body = new THREE.Mesh(new THREE.BoxGeometry(19, 6.8, 10.5), m.stone);
    body.position.set(0, 3.4, 0);
    g.add(body);

    const { group: roofG, snowMesh } = this._createGableRoof(19.6, 11.0, 5.0, m.roof, m.snowCap);
    roofG.position.set(0, 6.7, 0);
    g.add(roofG);
    this.roofSnowMeshes.push({ mesh: snowMesh, elev: ref.ele });

    // Rooftop solar panel array (signature detail of Refugio Laguna Grande!)
    const solarMat = new THREE.MeshStandardMaterial({ color: 0x16294a, roughness: 0.2, metalness: 0.6 });
    const solar = new THREE.Mesh(new THREE.BoxGeometry(7.0, 0.18, 2.4), solarMat);
    solar.position.set(2.5, 9.6, 2.4);
    solar.rotation.x = 0.56;
    g.add(solar);

    // Wooden terrace overlooking Laguna Grande
    const deck = new THREE.Mesh(new THREE.BoxGeometry(18, 0.5, 3.6), m.wood);
    deck.position.set(0, 0.6, 6.9);
    g.add(deck);

    // Warm alpine windows
    for (const wx of [-6.5, -3.2, 0, 3.2, 6.5]) {
      const w1 = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 0.25), m.win);
      w1.position.set(wx, 2.3, 5.3);
      g.add(w1);
      const w2 = w1.clone();
      w2.position.y = 5.0;
      g.add(w2);
    }

    // Authentic stone windbreak bivouac circles (vivacs) nearby
    const vivacGeo = new THREE.TorusGeometry(2.3, 0.45, 6, 14);
    for (const [vx, vz] of [[-15, 7], [-19, 2], [15, 8]]) {
      const v = new THREE.Mesh(vivacGeo, m.darkStone);
      v.rotation.x = Math.PI / 2;
      v.position.set(vx, 0.4, vz);
      g.add(v);
    }

    return g;
  }

  _buildStoneShelter(ref) {
    // Refugio libre de Roncesvalles / Refugio Labradillo
    const m = this._materials();
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.BoxGeometry(10, 8, 8), m.darkStone);
    base.position.set(0, -3.8, 0);
    g.add(base);

    const body = new THREE.Mesh(new THREE.BoxGeometry(8.0, 3.8, 5.8), m.stone);
    body.position.set(0, 1.9, 0);
    g.add(body);

    const { group: roofG, snowMesh } = this._createGableRoof(8.6, 6.4, 2.5, m.roof, m.snowCap);
    roofG.position.set(0, 3.7, 0);
    g.add(roofG);
    this.roofSnowMeshes.push({ mesh: snowMesh, elev: ref.ele });

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.3, 0.3), m.wood);
    door.position.set(0, 1.15, 2.95);
    g.add(door);

    const win = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.0, 0.2), m.win);
    win.position.set(2.3, 2.0, 2.95);
    g.add(win);

    return g;
  }

  _buildChozo(ref) {
    // Traditional circular shepherd stone chozo (Chozo El Patillas)
    const m = this._materials();
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.6, 6, 12), m.darkStone);
    base.position.set(0, -2.8, 0);
    g.add(base);

    const wall = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 4.0, 2.8, 12), m.stone);
    wall.position.set(0, 1.4, 0);
    g.add(wall);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.3, 2.8, 12), m.roof);
    roof.position.set(0, 4.1, 0);
    g.add(roof);

    const snowCone = new THREE.Mesh(new THREE.ConeGeometry(4.35, 2.85, 12), m.snowCap.clone());
    snowCone.position.set(0, 4.25, 0);
    g.add(snowCone);
    this.roofSnowMeshes.push({ mesh: snowCone, elev: ref.ele });

    const door = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.0, 0.6), m.wood);
    door.position.set(0, 1.0, 3.7);
    g.add(door);

    return g;
  }

  _buildBridge() {
    // Puente de Roncesvalles: rustic granite arch bridge + turquoise pool
    const m = this._materials();
    const g = new THREE.Group();

    const deck = new THREE.Mesh(new THREE.BoxGeometry(16, 1.1, 4.2), m.stone);
    deck.position.set(0, 2.8, 0);
    g.add(deck);

    for (const sx of [-6.8, 6.8]) {
      const pier = new THREE.Mesh(new THREE.BoxGeometry(3.4, 8, 4.6), m.darkStone);
      pier.position.set(sx, -1.2, 0);
      g.add(pier);
    }

    for (const sz of [-1.85, 1.85]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(16, 1.3, 0.45), m.darkStone);
      wall.position.set(0, 3.9, sz);
      g.add(wall);
    }

    // Natural pool water under the bridge
    const poolMat = new THREE.MeshStandardMaterial({
      color: 0x1e88a8,
      roughness: 0.14,
      metalness: 0.25,
      transparent: true,
      opacity: 0.85,
    });
    const pool = new THREE.Mesh(new THREE.CircleGeometry(14, 24), poolMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.35, 5);
    g.add(pool);
    this.waterMeshes.push(poolMat);

    return g;
  }

  _buildParking() {
    // Parking de La Alameda trailhead signpost + stone wall
    const m = this._materials();
    const g = new THREE.Group();

    const pad = new THREE.Mesh(new THREE.BoxGeometry(22, 4, 14), m.darkStone);
    pad.position.set(0, -1.8, 0);
    g.add(pad);

    // Wooden info kiosk / shelter sign
    for (const px of [-2.2, 2.2]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 4.2, 8), m.wood);
      post.position.set(px, 2.1, 0);
      g.add(post);
    }
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(4.6, 2.2, 0.28),
      new THREE.MeshStandardMaterial({ color: 0xe8dfd1, roughness: 0.7 })
    );
    board.position.set(0, 2.4, 0);
    g.add(board);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.4, 2.2), m.terraRoof);
    roof.position.set(0, 4.2, 0);
    roof.rotation.x = 0.22;
    g.add(roof);

    return g;
  }

  _buildFountain() {
    // Carved granite mountain spring trough + glowing cyan water spout
    const m = this._materials();
    const g = new THREE.Group();

    const base = new THREE.Mesh(new THREE.BoxGeometry(5.5, 4, 4.2), m.darkStone);
    base.position.set(0, -1.8, 0);
    g.add(base);

    const pillar = new THREE.Mesh(new THREE.BoxGeometry(1.8, 3.0, 1.4), m.stone);
    pillar.position.set(0, 1.5, -1.0);
    g.add(pillar);

    const trough = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.3, 2.2), m.stone);
    trough.position.set(0, 0.65, 0.6);
    g.add(trough);

    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.45,
      roughness: 0.1,
      metalness: 0.2,
    });
    const waterTop = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.6), waterMat);
    waterTop.rotation.x = -Math.PI / 2;
    waterTop.position.set(0, 1.32, 0.6);
    g.add(waterTop);

    const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 1.4, 8), waterMat);
    jet.position.set(0, 1.9, -0.1);
    jet.rotation.x = 0.45;
    g.add(jet);
    this.waterMeshes.push(waterMat);

    return g;
  }

  _buildLagunaGrande() {
    // Glacial lake Laguna Grande de Gredos nestled in its real 1940m basin
    const lg = this.data.lagunaGrande;
    const shape = new THREE.Shape();
    // Natural elongated glacial lake silhouette (~380m N-S x ~190m E-W)
    shape.moveTo(-45, -175);
    shape.bezierCurveTo(60, -195, 115, -80, 95, 25);
    shape.bezierCurveTo(85, 130, 35, 195, -45, 185);
    shape.bezierCurveTo(-115, 165, -125, 45, -95, -60);
    shape.bezierCurveTo(-80, -135, -90, -160, -45, -175);

    const geo = new THREE.ShapeGeometry(shape, 24);
    geo.rotateX(-Math.PI / 2);

    this.lagunaMat = new THREE.MeshStandardMaterial({
      color: 0x155e75,
      emissive: 0x082f49,
      emissiveIntensity: 0.25,
      roughness: 0.12,
      metalness: 0.45,
      transparent: true,
      opacity: 0.88,
    });

    const mesh = new THREE.Mesh(geo, this.lagunaMat);
    mesh.position.set(lg.x, this.terrain.elevToY(lg.ele) + 3.5, lg.z);
    this.group.add(mesh);
    this.items.push({ obj: mesh, x: lg.x, z: lg.z, elev: lg.ele + 3.5, baseScale: 1, kind: 'lake', keepScale: true });
  }

  _buildAll() {
    // 1. Refuges (3D architectural models)
    for (const ref of this.data.refuges) {
      let model;
      if (ref.style === 'reguero_llano') model = this._buildRegueroLlano(ref);
      else if (ref.style === 'elola') model = this._buildElola(ref);
      else if (ref.style === 'chozo') model = this._buildChozo(ref);
      else model = this._buildStoneShelter(ref);

      model.rotation.y = ref.rotY || 0;
      const y = this.terrain.getYAt(ref.x, ref.z);
      model.position.set(ref.x, y, ref.z);
      this.group.add(model);
      this.items.push({ obj: model, x: ref.x, z: ref.z, elev: ref.ele, baseScale: 1.0, kind: 'refuge' });
    }

    // 2. Puente de Roncesvalles
    const bridgePoi = this.data.pois.find(p => p.id === 'puente-roncesvalles');
    if (bridgePoi) {
      const bridge = this._buildBridge();
      bridge.rotation.y = 0.65;
      bridge.position.set(bridgePoi.x, this.terrain.getYAt(bridgePoi.x, bridgePoi.z), bridgePoi.z);
      this.group.add(bridge);
      this.items.push({ obj: bridge, x: bridgePoi.x, z: bridgePoi.z, elev: bridgePoi.ele, baseScale: 1.0, kind: 'bridge' });
    }

    // 3. Parking de La Alameda
    const startPoi = this.data.pois.find(p => p.id === 'parking');
    if (startPoi) {
      const parking = this._buildParking();
      parking.rotation.y = -0.4;
      parking.position.set(startPoi.x, this.terrain.getYAt(startPoi.x, startPoi.z), startPoi.z);
      this.group.add(parking);
      this.items.push({ obj: parking, x: startPoi.x, z: startPoi.z, elev: startPoi.ele, baseScale: 1.0, kind: 'start' });
    }

    // 4. Water Fountains (Wikiloc Fuente de los Cavadores + OSM/IGN springs)
    const cavadores = this.data.pois.find(p => p.id === 'fuente-cavadores');
    const allFountains = [...(cavadores ? [cavadores] : []), ...this.data.springs];
    for (const sp of allFountains) {
      const f = this._buildFountain();
      f.position.set(sp.x, this.terrain.getYAt(sp.x, sp.z), sp.z);
      this.group.add(f);
      this.items.push({ obj: f, x: sp.x, z: sp.z, elev: sp.ele, baseScale: 1.0, kind: 'spring' });
    }

    // 5. Laguna Grande de Gredos
    this._buildLagunaGrande();
  }

  refreshHeights() {
    for (const it of this.items) {
      if (it.kind === 'lake') {
        it.obj.position.y = this.terrain.elevToY(it.elev);
      } else {
        it.obj.position.y = this.terrain.getYAt(it.x, it.z);
      }
    }
  }

  update(dt, elapsed, cameraPos, weatherState) {
    // True 1:1 scale when close (<320m), gently boosting up to 2.8x from multi-km overview so huts remain visible landmarks!
    for (const it of this.items) {
      if (it.keepScale) continue;
      const dist = cameraPos.distanceTo(it.obj.position);
      const s = THREE.MathUtils.clamp(1.0 + Math.max(0, dist - 280) / 1700, 1.0, 2.75);
      it.obj.scale.setScalar(s);
    }

    // Snow caps on refuge roofs respond to snow coverage & snowline
    for (const rs of this.roofSnowMeshes) {
      const above = THREE.MathUtils.smoothstep(rs.elev, weatherState.snowLine - 100, weatherState.snowLine + 90);
      rs.mesh.material.opacity = THREE.MathUtils.clamp(weatherState.snowAmount * above * 1.15, 0, 0.96);
    }

    // Warm refuge windows glow brighter at dawn/dusk/night or stormy overcast
    const duskBoost = THREE.MathUtils.clamp(1.0 - weatherState.sunElevationDeg / 18.0, 0.15, 1.4);
    for (const wm of this.windowMats) {
      wm.emissiveIntensity = duskBoost * (0.8 + weatherState.overcast * 0.5);
    }

    // Laguna Grande freezes / frosts when snow is active near 1940m
    if (this.lagunaMat) {
      const freeze = THREE.MathUtils.clamp(
        weatherState.snowAmount * THREE.MathUtils.smoothstep(1945, weatherState.snowLine - 150, weatherState.snowLine + 120),
        0,
        1
      );
      this.lagunaMat.color.setRGB(
        THREE.MathUtils.lerp(0.08, 0.72, freeze),
        THREE.MathUtils.lerp(0.37, 0.84, freeze),
        THREE.MathUtils.lerp(0.46, 0.93, freeze)
      );
      this.lagunaMat.roughness = THREE.MathUtils.lerp(0.12, 0.45, freeze);
    }

    // Gentle chimney smoke drift at Reguero Llano
    const windDrift = 0.4 + weatherState.windKmh * 0.04;
    for (const p of this.smokeParticles) {
      const t = (elapsed * 0.16 + p.userData.phase) % 1.0;
      p.position.x = p.userData.baseX + t * 5.0 * windDrift;
      p.position.y = p.userData.baseY + t * 14.0;
      p.position.z = p.userData.baseZ + Math.sin(elapsed * 1.1 + t * 6.0) * 1.1;
      const sc = 0.65 + t * 2.2;
      p.scale.setScalar(sc);
      p.material.opacity = Math.sin(t * Math.PI) * 0.34;
    }
  }
}
