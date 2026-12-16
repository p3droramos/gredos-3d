import * as THREE from 'three';

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Falha ao carregar ${url}`));
    img.src = url;
  });
}

function loadTexture(loader, url, isColor = true) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      tex => {
        tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.anisotropy = 8;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        resolve(tex);
      },
      undefined,
      err => reject(err)
    );
  });
}

export class GredosTerrain {
  constructor(meta) {
    this.meta = meta;
    this.widthM = meta.widthM;   // 8500
    this.heightM = meta.heightM; // 14000
    this.minElev = meta.minElev; // 1192
    this.maxElev = meta.maxElev; // 2588
    this.elevRange = this.maxElev - this.minElev;
    this.exag = 1.0;

    this.demW = 0;
    this.demH = 0;
    this.elevGrid = null;
    this.slopeGrid = null;

    this.group = new THREE.Group();
    this.mesh = null;
    this.skirtMesh = null;
    this.uniforms = null;
  }

  async init(onProgress = () => {}) {
    const texLoader = new THREE.TextureLoader();

    onProgress(22, 'Decodificando grade altimétrica 16-bit (IGN)...');
    const demImg = await loadImage('assets/dem16.png');
    this.demW = demImg.width;
    this.demH = demImg.height;

    const canvas = document.createElement('canvas');
    canvas.width = this.demW;
    canvas.height = this.demH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(demImg, 0, 0);
    const pixels = ctx.getImageData(0, 0, this.demW, this.demH).data;

    const total = this.demW * this.demH;
    this.elevGrid = new Float32Array(total);
    this.slopeGrid = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const q16 = (pixels[p] << 8) | pixels[p + 1];
      this.elevGrid[i] = this.minElev + (q16 / 65535.0) * this.elevRange;
      this.slopeGrid[i] = (pixels[p + 2] / 255.0) * 65.0;
    }

    onProgress(42, 'Carregando satélite Ultra-HD (6 tiles IGN PNOA) e topográfico...');
    const [sat00, sat01, sat10, sat11, sat20, sat21, topoTex, normalTex, demTex] = await Promise.all([
      loadTexture(texLoader, 'assets/pnoa_r0_c0.webp', true),
      loadTexture(texLoader, 'assets/pnoa_r0_c1.webp', true),
      loadTexture(texLoader, 'assets/pnoa_r1_c0.webp', true),
      loadTexture(texLoader, 'assets/pnoa_r1_c1.webp', true),
      loadTexture(texLoader, 'assets/pnoa_r2_c0.webp', true),
      loadTexture(texLoader, 'assets/pnoa_r2_c1.webp', true),
      loadTexture(texLoader, 'assets/mtn25_topo.webp', true),
      loadTexture(texLoader, 'assets/terrain_normal.webp', false),
      loadTexture(texLoader, 'assets/dem16.png', false),
    ]);

    onProgress(78, 'Construindo malha 3D de alta precisão...');
    this._buildMesh({ sat00, sat01, sat10, sat11, sat20, sat21 }, topoTex, normalTex, demTex);
    this._buildSkirt();
  }

  getElevationAt(x, z) {
    const u = (x + this.widthM * 0.5) / this.widthM;
    const v = (z + this.heightM * 0.5) / this.heightM;
    const fx = Math.max(0, Math.min(this.demW - 1.001, u * (this.demW - 1)));
    const fy = Math.max(0, Math.min(this.demH - 1.001, v * (this.demH - 1)));
    const x0 = fx | 0, y0 = fy | 0;
    const tx = fx - x0, ty = fy - y0;
    const i00 = y0 * this.demW + x0;
    const e00 = this.elevGrid[i00];
    const e10 = this.elevGrid[i00 + 1];
    const e01 = this.elevGrid[i00 + this.demW];
    const e11 = this.elevGrid[i00 + this.demW + 1];
    return (e00 * (1 - tx) + e10 * tx) * (1 - ty) + (e01 * (1 - tx) + e11 * tx) * ty;
  }

  getSlopeAt(x, z) {
    const u = (x + this.widthM * 0.5) / this.widthM;
    const v = (z + this.heightM * 0.5) / this.heightM;
    const ix = Math.max(0, Math.min(this.demW - 1, Math.round(u * (this.demW - 1))));
    const iy = Math.max(0, Math.min(this.demH - 1, Math.round(v * (this.demH - 1))));
    return this.slopeGrid[iy * this.demW + ix];
  }

  elevToY(elev) {
    return (elev - this.minElev) * this.exag;
  }

  getYAt(x, z) {
    return this.elevToY(this.getElevationAt(x, z));
  }

  _buildMesh(satTiles, topoTex, normalTex, demTex) {
    const segX = 360;
    const segZ = 592;
    const geo = new THREE.PlaneGeometry(this.widthM, this.heightM, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const baseElev = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const elev = this.getElevationAt(x, z);
      baseElev[i] = elev;
      pos.setY(i, elev - this.minElev);
    }
    geo.setAttribute('aElev', new THREE.BufferAttribute(baseElev, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    this._baseElevAttr = baseElev;
    this._geo = geo;

    this.uniforms = {
      uSat00: { value: satTiles.sat00 },
      uSat01: { value: satTiles.sat01 },
      uSat10: { value: satTiles.sat10 },
      uSat11: { value: satTiles.sat11 },
      uSat20: { value: satTiles.sat20 },
      uSat21: { value: satTiles.sat21 },
      uTopoTex: { value: topoTex },
      uNormalMap: { value: normalTex },
      uDemTex: { value: demTex },
      uLayerMode: { value: 0 }, // 0=sat, 1=topo, 2=slope
      uExag: { value: 1.0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.5, 0.7).normalize() },
      uSunColor: { value: new THREE.Color(0xfff1dc) },
      uSunIntensity: { value: 1.15 },
      uAmbientColor: { value: new THREE.Color(0x526b8c) },
      uFogColor: { value: new THREE.Color(0x8cb4d8) },
      uFogDensity: { value: 0.000042 },
      uSnowAmount: { value: 0.0 },
      uSnowLine: { value: 1850.0 },
      uOvercast: { value: 0.0 },
      uWetness: { value: 0.0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aElev;
        varying vec2 vUv;
        varying float vElev;
        varying vec3 vWorldPos;

        void main() {
          vUv = uv;
          vElev = aElev;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSat00;
        uniform sampler2D uSat01;
        uniform sampler2D uSat10;
        uniform sampler2D uSat11;
        uniform sampler2D uSat20;
        uniform sampler2D uSat21;
        uniform sampler2D uTopoTex;
        uniform sampler2D uNormalMap;
        uniform sampler2D uDemTex;
        uniform int uLayerMode;
        uniform float uExag;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform vec3 uAmbientColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uSnowAmount;
        uniform float uSnowLine;
        uniform float uOvercast;
        uniform float uWetness;

        varying vec2 vUv;
        varying float vElev;
        varying vec3 vWorldPos;

        vec3 sampleUhdSat(vec2 uv) {
          float isEast = step(0.5, uv.x);
          float lu = clamp(fract(uv.x * 2.0), 0.0004, 0.9996);
          if (uv.x >= 0.9999) lu = 0.9996;
          if (uv.y >= 0.6666667) {
            float lv = clamp((uv.y - 0.6666667) * 3.0, 0.0004, 0.9996);
            return isEast < 0.5 ? texture2D(uSat00, vec2(lu, lv)).rgb : texture2D(uSat01, vec2(lu, lv)).rgb;
          } else if (uv.y >= 0.3333333) {
            float lv = clamp((uv.y - 0.3333333) * 3.0, 0.0004, 0.9996);
            return isEast < 0.5 ? texture2D(uSat10, vec2(lu, lv)).rgb : texture2D(uSat11, vec2(lu, lv)).rgb;
          } else {
            float lv = clamp(uv.y * 3.0, 0.0004, 0.9996);
            return isEast < 0.5 ? texture2D(uSat20, vec2(lu, lv)).rgb : texture2D(uSat21, vec2(lu, lv)).rgb;
          }
        }

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float valueNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        vec3 slopeColor(float deg) {
          vec3 c0 = vec3(0.14, 0.68, 0.36); // <15 deg
          vec3 c1 = vec3(0.92, 0.76, 0.14); // 15-28
          vec3 c2 = vec3(0.96, 0.45, 0.12); // 28-38
          vec3 c3 = vec3(0.90, 0.22, 0.22); // 38-48
          vec3 c4 = vec3(0.58, 0.20, 0.85); // 48+
          if (deg < 15.0) return mix(c0, c1, smoothstep(8.0, 15.0, deg));
          if (deg < 28.0) return mix(c1, c2, smoothstep(15.0, 28.0, deg));
          if (deg < 38.0) return mix(c2, c3, smoothstep(28.0, 38.0, deg));
          return mix(c3, c4, smoothstep(38.0, 52.0, deg));
        }

        void main() {
          vec3 nm = texture2D(uNormalMap, vUv).rgb * 2.0 - 1.0;
          vec3 N = normalize(vec3(nm.x * uExag, max(0.05, nm.z), -nm.y * uExag));
          float slopeDeg = texture2D(uDemTex, vUv).b * 65.0;

          vec3 sat = sampleUhdSat(vUv);
          vec3 topo = texture2D(uTopoTex, vUv).rgb;

          vec3 albedo = sat;
          if (uLayerMode == 1) {
            albedo = topo;
          } else if (uLayerMode == 2) {
            vec3 sc = slopeColor(slopeDeg);
            albedo = mix(sat * 0.55, sc, 0.72);
          }

          // Subtle rain wetness darkening on rock/ground
          albedo *= mix(1.0, 0.76, uWetness * (1.0 - smoothstep(20.0, 50.0, slopeDeg) * 0.3));

          // Realistic alpine winter snow accumulation (elevation + slope + north aspect + noise)
          float snowMask = 0.0;
          if (uSnowAmount > 0.005) {
            float n1 = valueNoise(vWorldPos.xz * 0.0045) * 0.65 + valueNoise(vWorldPos.xz * 0.018) * 0.35;
            // North-facing slopes (-Z) hold snow ~110m lower than sunny South-facing slopes (+Z)
            float northBias = clamp(-N.z, -1.0, 1.0) * 95.0;
            float effLine = uSnowLine - northBias - (uSnowAmount * 140.0) + (n1 - 0.5) * 140.0;
            float elevFactor = smoothstep(effLine - 65.0, effLine + 145.0, vElev);
            // Steep granite cliffs shed snow (>40-52 deg)
            float cliffShed = 1.0 - smoothstep(30.0 + uSnowAmount * 14.0, 48.0 + uSnowAmount * 10.0, slopeDeg);
            snowMask = clamp(elevFactor * cliffShed * smoothstep(0.0, 0.35, uSnowAmount) * (0.45 + 0.65 * uSnowAmount), 0.0, 1.0);

            // In topo mode, keep snow subtle so contour lines remain readable
            float snowOpacity = (uLayerMode == 1) ? snowMask * 0.42 : snowMask * 0.94;
            vec3 snowCol = mix(vec3(0.84, 0.90, 0.97), vec3(0.97, 0.99, 1.0), n1);
            albedo = mix(albedo, snowCol, snowOpacity);
          }

          // Directional sunlight + hemisphere alpine sky fill + subtle rim
          vec3 L = normalize(uSunDir);
          float sunUp = smoothstep(-0.06, 0.14, L.y);
          float ndl = max(dot(N, L), 0.0);
          float halfLambert = ndl * 0.78 + 0.22;

          // Subtle micro-AO from steep gullies
          float ao = mix(0.82, 1.0, clamp(N.y * 1.15, 0.0, 1.0));

          // Direct sun attenuated by overcast cloud cover
          float directAtten = mix(1.0, 0.24, uOvercast) * sunUp;
          vec3 direct = uSunColor * (ndl * uSunIntensity * directAtten);

          // Cool blue-slate sky hemisphere light (brighter on upward faces, bluish in snow shadows)
          vec3 skyFill = mix(uAmbientColor * 0.62, uAmbientColor * 1.18, N.y * 0.5 + 0.5);
          skyFill *= mix(0.42, 1.0, max(sunUp, 0.32));
          skyFill *= mix(1.0, 0.85, uOvercast);

          // Subtle specular glint on snow or wet granite
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 H = normalize(L + V);
          float specPow = mix(18.0, 44.0, snowMask);
          float specAmt = (snowMask * 0.22 + uWetness * 0.14) * directAtten;
          vec3 spec = uSunColor * pow(max(dot(N, H), 0.0), specPow) * specAmt;

          vec3 color = albedo * (skyFill * ao + direct * (0.85 + 0.15 * halfLambert)) + spec;

          // Subtle topographic contour grid feel in non-sat? Keep clean natural look!
          // Exponential distance + valley atmospheric perspective fog
          float dist = length(cameraPosition - vWorldPos);
          float elevFogBoost = mix(1.25, 0.75, clamp((vElev - 1200.0) / 1400.0, 0.0, 1.0));
          float fogFactor = 1.0 - exp(-pow(dist * uFogDensity * elevFogBoost, 1.55));
          fogFactor = clamp(fogFactor, 0.0, 0.94);

          color = mix(color, uFogColor, fogFactor);
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = false;
    this.group.add(this.mesh);
  }

  _buildSkirt() {
    // Clean geological slate cutaway walls around the 4 perimeter edges
    const baseY = -160;
    const hw = this.widthM * 0.5;
    const hh = this.heightM * 0.5;
    const samplesX = 180;
    const samplesZ = 296;

    const positions = [];
    const indices = [];
    let vIdx = 0;

    const addEdge = (pts) => {
      const start = vIdx;
      for (const [x, z] of pts) {
        const y = this.getYAt(x, z);
        positions.push(x, y, z);
        positions.push(x, baseY, z);
        vIdx += 2;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = start + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    };

    const north = [], south = [], east = [], west = [];
    for (let i = 0; i <= samplesX; i++) {
      const x = -hw + (i / samplesX) * this.widthM;
      north.push([x, -hh]);
      south.push([hw - (i / samplesX) * this.widthM, hh]);
    }
    for (let i = 0; i <= samplesZ; i++) {
      const z = -hh + (i / samplesZ) * this.heightM;
      east.push([hw, z]);
      west.push([-hw, hh - (i / samplesZ) * this.heightM]);
    }
    addEdge(north);
    addEdge(east);
    addEdge(south);
    addEdge(west);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0x172030,
      roughness: 0.95,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    this.skirtMesh = new THREE.Mesh(geo, mat);
    this.group.add(this.skirtMesh);
  }

  setExaggeration(factor) {
    this.exag = factor;
    if (!this._geo) return;
    const pos = this._geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, (this._baseElevAttr[i] - this.minElev) * factor);
    }
    pos.needsUpdate = true;
    this._geo.computeBoundingSphere();
    this.uniforms.uExag.value = factor;

    // Rebuild skirt to match new edge elevations
    if (this.skirtMesh) {
      this.group.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      this._buildSkirt();
    }
  }

  setLayerMode(mode) {
    const map = { sat: 0, topo: 1, slope: 2 };
    this.uniforms.uLayerMode.value = map[mode] ?? 0;
  }
}
