import * as THREE from 'three';

const WMO_PT = {
  0: 'Céu limpo',
  1: 'Quase limpo',
  2: 'Parcialmente nublado',
  3: 'Nublado',
  45: 'Neblina',
  48: 'Nevoeiro gelado',
  51: 'Chuvisco leve',
  53: 'Chuvisco',
  55: 'Chuvisco forte',
  61: 'Chuva leve',
  63: 'Chuva moderada',
  65: 'Chuva forte',
  66: 'Chuva congelante',
  71: 'Neve leve',
  73: 'Neve moderada',
  75: 'Neve forte',
  77: 'Grãos de neve',
  80: 'Pancadas de chuva',
  81: 'Chuva forte',
  85: 'Pancadas de neve',
  86: 'Nevasca',
};

export function describeWmo(code) {
  return WMO_PT[code] || `Tempo (${code})`;
}

/**
 * Astronomical solar position for Sierra de Gredos (40.295°N, -5.268°W) on Dec 21-23 (CET = UTC+1)
 */
export function computeWinterSun(dayIdx, hourCET, latDeg = 40.295, lonDeg = -5.268) {
  // Dec 21 = day of year 355 (Winter Solstice, declination ~ -23.44 deg)
  const doy = 355 + dayIdx;
  const gamma = (2 * Math.PI / 365) * (doy - 1 + (hourCET - 12) / 24);
  const decl = -23.44 * Math.PI / 180 * Math.cos(2 * Math.PI * (doy + 10) / 365);
  const eqTimeMin = 229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma)
    - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));

  // Spain CET is UTC+1 (tzOffset = +60 min)
  const trueSolarMin = hourCET * 60 + eqTimeMin + 4 * lonDeg - 60;
  const hourAngle = ((trueSolarMin / 4) - 180) * Math.PI / 180;
  const lat = latDeg * Math.PI / 180;

  const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  const alt = Math.asin(THREE.MathUtils.clamp(sinAlt, -1, 1));
  const cosAz = (Math.sin(decl) - Math.sin(lat) * sinAlt) / (Math.cos(lat) * Math.cos(alt) + 1e-6);
  let az = Math.acos(THREE.MathUtils.clamp(cosAz, -1, 1));
  if (hourAngle > 0) az = 2 * Math.PI - az; // Afternoon: West (>180 deg)

  // Convert azimuth (0=North=-Z, 90=East=+X, 180=South=+Z, 270=West=-X) to Three.js direction
  const cosAlt = Math.cos(alt);
  const dir = new THREE.Vector3(
    Math.sin(az) * cosAlt,
    Math.sin(alt),
    -Math.cos(az) * cosAlt
  ).normalize();

  return {
    dir,
    elevationDeg: alt * 180 / Math.PI,
    azimuthDeg: az * 180 / Math.PI,
  };
}

export class GredosWeather {
  constructor(scene, terrain, snapshot) {
    this.scene = scene;
    this.terrain = terrain;
    this.data = snapshot;
    this.isLive = false;

    this.state = {
      mode: 'clear', // 'clear' | 'forecast' | 'manual'
      dayIdx: 0,     // 0=21 Dec, 1=22 Dec, 2=23 Dec
      hour: 11.0,    // CET
      snowAmount: 0.0,
      snowLine: 1850,
      overcast: 0.0,
      precipType: 'none', // 'none' | 'rain' | 'snow' | 'blizzard'
      windKmh: 15,
      sunElevationDeg: 22,
      sunAzimuthDeg: 155,
      wetness: 0.0,
    };

    this._buildLights();
    this._buildSkyDome();
    this._buildCloudDeck();
    this._buildPrecipitation();
  }

  async refreshLiveForecast(onUpdated) {
    try {
      const bands = [
        { id: 'valley', lat: 40.3484, lon: -5.2893, ele: 1230 },
        { id: 'refuge', lat: 40.2760, lon: -5.2371, ele: 1905 },
        { id: 'summit', lat: 40.2704, lon: -5.2616, ele: 2175 },
      ];
      const results = await Promise.all(bands.map(async b => {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${b.lat}&longitude=${b.lon}&elevation=${b.ele}&hourly=temperature_2m,apparent_temperature,precipitation,rain,snowfall,snow_depth,weather_code,cloud_cover,wind_speed_10m,wind_gusts_10m,freezing_level_height&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,wind_speed_10m_max,sunrise,sunset&timezone=Europe/Madrid&start_date=2026-12-21&end_date=2026-12-23`;
        const r = await fetch(url);
        if (!r.ok) throw new Error('status ' + r.status);
        return { id: b.id, json: await r.json() };
      }));
      for (const res of results) {
        if (res.json.hourly && this.data.bands[res.id]) {
          this.data.bands[res.id].hourly = res.json.hourly;
          this.data.bands[res.id].daily = res.json.daily;
        }
      }
      this.isLive = true;
      if (onUpdated) onUpdated();
    } catch {
      // Keep embedded snapshot silently
    }
  }

  getForecastAt(dayIdx, hour) {
    const hIdx = Math.max(0, Math.min(71, dayIdx * 24 + Math.round(hour)));
    const read = (bandId) => {
      const h = this.data.bands[bandId].hourly;
      return {
        temp: h.temperature_2m[hIdx],
        feels: h.apparent_temperature[hIdx],
        precip: h.precipitation[hIdx] || 0,
        rain: h.rain[hIdx] || 0,
        snowfall: h.snowfall[hIdx] || 0,
        snowDepth: h.snow_depth[hIdx] || 0,
        code: h.weather_code[hIdx],
        clouds: h.cloud_cover[hIdx] || 0,
        wind: h.wind_speed_10m[hIdx] || 0,
        gusts: h.wind_gusts_10m[hIdx] || 0,
        freezeLevel: h.freezing_level_height[hIdx] || 2200,
      };
    };
    const valley = read('valley');
    const refuge = read('refuge');
    const summit = read('summit');
    const daily = this.data.bands.refuge.daily;
    return {
      valley,
      refuge,
      summit,
      sunrise: (daily.sunrise[dayIdx] || '2026-12-21T08:40').slice(11, 16),
      sunset: (daily.sunset[dayIdx] || '2026-12-21T17:58').slice(11, 16),
      dailyPrecip: daily.precipitation_sum[dayIdx] || 0,
      dailyWindMax: daily.wind_speed_10m_max[dayIdx] || 0,
    };
  }

  _buildLights() {
    this.sunLight = new THREE.DirectionalLight(0xfff1dc, 2.2);
    this.scene.add(this.sunLight);
    this.hemiLight = new THREE.HemisphereLight(0x9bc4f0, 0x3b4859, 0.95);
    this.scene.add(this.hemiLight);
  }

  _buildSkyDome() {
    this.skyUniforms = {
      uSunDir: { value: new THREE.Vector3(0.4, 0.4, 0.7).normalize() },
      uTopColor: { value: new THREE.Color(0x164488) },
      uHorizonColor: { value: new THREE.Color(0x96c2e8) },
      uSunGlowColor: { value: new THREE.Color(0xffe0a8) },
      uOvercast: { value: 0.0 },
    };
    const geo = new THREE.SphereGeometry(28000, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: this.skyUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunGlowColor;
        uniform float uOvercast;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 sky = mix(uHorizonColor, uTopColor, pow(h, 0.55));
          float sunAmt = max(dot(normalize(vDir), normalize(uSunDir)), 0.0);
          float sunGlow = pow(sunAmt, 14.0) * 0.42 + pow(sunAmt, 240.0) * 1.4;
          sky += uSunGlowColor * sunGlow * (1.0 - uOvercast * 0.85);
          if (vDir.y < 0.0) {
            float below = smoothstep(0.0, -0.34, vDir.y);
            vec3 deepSlate = mix(vec3(0.06, 0.11, 0.19), uHorizonColor * 0.42, 0.45);
            sky = mix(uHorizonColor, deepSlate, below);
          }
          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.skyMesh);
  }

  _buildCloudDeck() {
    this.cloudUniforms = {
      uTime: { value: 0 },
      uCoverage: { value: 0.0 },
      uColor: { value: new THREE.Color(0xdbe5f2) },
    };
    const geo = new THREE.PlaneGeometry(34000, 34000, 1, 1);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: this.cloudUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWp;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWp = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uCoverage;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vWp;

        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.02; a *= 0.5; }
          return v;
        }
        void main() {
          if (uCoverage < 0.02) discard;
          vec2 uv = vUv * 7.5 + vec2(uTime * 0.012, uTime * 0.005);
          float n = fbm(uv);
          float edge = smoothstep(0.5, 0.16, length(vUv - 0.5));
          float density = smoothstep(1.0 - uCoverage * 0.92, 1.02 - uCoverage * 0.35, n);
          float alpha = density * edge * clamp(uCoverage * 0.85, 0.0, 0.84);
          if (alpha < 0.01) discard;
          vec3 col = mix(uColor * 0.72, uColor, smoothstep(0.35, 0.8, n));
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    this.cloudMesh = new THREE.Mesh(geo, mat);
    this.cloudMesh.position.y = 2450;
    this.scene.add(this.cloudMesh);
  }

  _buildPrecipitation() {
    const count = 3400;
    this.precipBox = { x: 2400, y: 1200, z: 2400 };
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * this.precipBox.x;
      positions[i * 3 + 1] = (Math.random() - 0.5) * this.precipBox.y;
      positions[i * 3 + 2] = (Math.random() - 0.5) * this.precipBox.z;
      seeds[i] = Math.random() * 6.28;
    }
    this.precipSeeds = seeds;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // Soft circular snow/rain sprite
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const ctx = c.getContext('2d');
    const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.5, 'rgba(230,242,255,0.75)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);
    const sprite = new THREE.CanvasTexture(c);

    this.precipMat = new THREE.PointsMaterial({
      size: 16,
      map: sprite,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      color: 0xffffff,
    });
    this.precipPoints = new THREE.Points(geo, this.precipMat);
    this.precipPoints.frustumCulled = false;
    this.scene.add(this.precipPoints);
  }

  applyState() {
    const s = this.state;

    // If forecast mode, derive visual parameters from actual Dec 21-23 Open-Meteo data
    if (s.mode === 'forecast') {
      const fc = this.getForecastAt(s.dayIdx, s.hour);
      const clouds = Math.max(fc.refuge.clouds, fc.summit.clouds) / 100.0;
      const freeze = fc.refuge.freezeLevel || 2000;
      const snowDepthCm = (fc.summit.snowDepth || 0) * 100;
      const precip = Math.max(fc.valley.precip, fc.refuge.precip, fc.summit.precip);
      const snowfall = Math.max(fc.refuge.snowfall, fc.summit.snowfall);

      s.overcast = clouds;
      s.windKmh = Math.round(fc.summit.wind);
      // Even light forecasted snow (1-2 cm) + subzero summit shows subtle alpine dusting above freezing line
      const hasSnow = snowDepthCm > 0.2 || snowfall > 0 || fc.summit.code === 71 || fc.summit.code === 73 || fc.summit.temp <= 0;
      s.snowLine = Math.round(Math.max(1350, Math.min(2300, freeze - 80)) / 25) * 25;
      s.snowAmount = hasSnow ? THREE.MathUtils.clamp(0.28 + snowDepthCm * 0.05 + snowfall * 0.15, 0.28, 0.85) : 0.08;

      if (snowfall > 0.2 || (precip > 0.1 && fc.summit.temp <= 0.5)) {
        s.precipType = s.windKmh > 32 ? 'blizzard' : 'snow';
      } else if (precip > 0.1) {
        s.precipType = 'rain';
      } else {
        s.precipType = 'none';
      }
      s.wetness = s.precipType === 'rain' ? 0.65 : 0.0;
    } else if (s.mode === 'clear') {
      s.snowAmount = 0.0;
      s.overcast = 0.0;
      s.precipType = 'none';
      s.wetness = 0.0;
    } else {
      s.wetness = s.precipType === 'rain' ? 0.72 : 0.0;
    }

    // Astronomical sun for Dec 21-23
    const sun = computeWinterSun(s.dayIdx, s.hour);
    s.sunElevationDeg = sun.elevationDeg;
    s.sunAzimuthDeg = sun.azimuthDeg;

    const elevNorm = THREE.MathUtils.clamp(sun.elevationDeg / 26.0, -0.35, 1.0);
    const isGolden = THREE.MathUtils.clamp(1.0 - Math.abs(sun.elevationDeg - 5.0) / 14.0, 0, 1);
    const isDay = THREE.MathUtils.smoothstep(sun.elevationDeg, -5, 10);

    // Sun color & intensity
    const sunCol = new THREE.Color(0xfff4e4).lerp(new THREE.Color(0xff944d), isGolden * 0.82);
    if (sun.elevationDeg < -1) sunCol.set(0x476898);

    // Sky palette blended with overcast
    const clearTop = new THREE.Color(0x0b162c).lerp(new THREE.Color(0x16498f), isDay);
    const clearHor = new THREE.Color(0x1b2b48).lerp(new THREE.Color(0x98c4e8), isDay);
    if (isGolden > 0.05 && sun.elevationDeg > -4) {
      clearHor.lerp(new THREE.Color(0xf0a66b), isGolden * 0.65);
    }
    const cloudGrayTop = new THREE.Color(0x1b2432).lerp(new THREE.Color(0x5d6d82), isDay);
    const cloudGrayHor = new THREE.Color(0x283446).lerp(new THREE.Color(0x9fb0c4), isDay);

    const topColor = clearTop.clone().lerp(cloudGrayTop, s.overcast * 0.85);
    const horColor = clearHor.clone().lerp(cloudGrayHor, s.overcast * 0.85);

    this.skyUniforms.uSunDir.value.copy(sun.dir);
    this.skyUniforms.uTopColor.value.copy(topColor);
    this.skyUniforms.uHorizonColor.value.copy(horColor);
    this.skyUniforms.uSunGlowColor.value.copy(sunCol);
    this.skyUniforms.uOvercast.value = s.overcast;

    // Scene lights (for 3D refuges, bridges, fountains)
    this.sunLight.position.copy(sun.dir).multiplyScalar(9000);
    this.sunLight.color.copy(sunCol);
    this.sunLight.intensity = THREE.MathUtils.lerp(0.25, 2.4, isDay) * (1.0 - s.overcast * 0.65);
    this.hemiLight.color.copy(horColor);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.35, 1.0, isDay);

    // Terrain shader uniforms
    const tu = this.terrain.uniforms;
    if (tu) {
      tu.uSunDir.value.copy(sun.dir);
      tu.uSunColor.value.copy(sunCol);
      tu.uSunIntensity.value = THREE.MathUtils.lerp(0.2, 1.32, isDay);
      tu.uAmbientColor.value.copy(horColor).multiplyScalar(0.75);
      tu.uFogColor.value.copy(horColor);
      const stormFog = s.precipType === 'blizzard' ? 0.00014 : (s.precipType !== 'none' ? 0.000095 : 0.000038);
      tu.uFogDensity.value = stormFog + s.overcast * 0.000068;
      tu.uSnowAmount.value = s.snowAmount;
      tu.uSnowLine.value = s.snowLine;
      tu.uOvercast.value = s.overcast;
      tu.uWetness.value = s.wetness;
    }

    // Cloud deck
    this.cloudUniforms.uCoverage.value = s.overcast;
    this.cloudUniforms.uColor.value.copy(horColor).lerp(new THREE.Color(0xffffff), isDay * 0.35);

    // Precipitation style
    if (s.precipType === 'none') {
      this.precipMat.opacity = 0;
    } else if (s.precipType === 'rain') {
      this.precipMat.color.set(0x9bd6ff);
      this.precipMat.size = 11;
      this.precipMat.opacity = 0.55;
    } else if (s.precipType === 'snow') {
      this.precipMat.color.set(0xf5faff);
      this.precipMat.size = 19;
      this.precipMat.opacity = 0.85;
    } else {
      this.precipMat.color.set(0xffffff);
      this.precipMat.size = 24;
      this.precipMat.opacity = 0.95;
    }
  }

  update(dt, elapsed, cameraPos) {
    this.cloudUniforms.uTime.value = elapsed * (0.6 + this.state.windKmh * 0.03);

    if (this.state.precipType !== 'none') {
      this.precipPoints.position.set(cameraPos.x, cameraPos.y, cameraPos.z);
      const attr = this.precipPoints.geometry.attributes.position;
      const arr = attr.array;
      const isRain = this.state.precipType === 'rain';
      const isBliz = this.state.precipType === 'blizzard';
      const fallSpeed = isRain ? 520 : (isBliz ? 175 : 85);
      const windX = (isBliz ? 190 : 35) + this.state.windKmh * 3.8;
      const bx = this.precipBox.x, by = this.precipBox.y, bz = this.precipBox.z;
      const hx = bx * 0.5, hy = by * 0.5, hz = bz * 0.5;

      for (let i = 0; i < this.precipSeeds.length; i++) {
        const idx = i * 3;
        const seed = this.precipSeeds[i];
        arr[idx] += (windX + (isRain ? 0 : Math.sin(elapsed * 2.1 + seed) * 28)) * dt;
        arr[idx + 1] -= fallSpeed * (0.8 + (seed % 0.4)) * dt;
        arr[idx + 2] += (isRain ? 0 : Math.cos(elapsed * 1.7 + seed) * 22) * dt;

        if (arr[idx + 1] < -hy) arr[idx + 1] += by;
        if (arr[idx] > hx) arr[idx] -= bx;
        if (arr[idx] < -hx) arr[idx] += bx;
        if (arr[idx + 2] > hz) arr[idx + 2] -= bz;
        if (arr[idx + 2] < -hz) arr[idx + 2] += bz;
      }
      attr.needsUpdate = true;
    }
  }
}
