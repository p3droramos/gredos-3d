import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GredosTerrain } from './terrain.js';
import { GredosStructures } from './structures.js';
import { GredosTrail } from './trail.js';
import { GredosWeather, describeWmo } from './weather.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const setProgress = (pct, text) => {
  $('#loader-fill').style.width = `${pct}%`;
  $('#loader-status').textContent = text;
};

function fmtHour(h) {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

class GredosApp {
  constructor() {
    this.canvas = $('#gl-canvas');
    this.labelsLayer = $('#labels-layer');
    this.clock = new THREE.Clock();

    this.data = null;
    this.terrain = null;
    this.structures = null;
    this.trail = null;
    this.weather = null;

    this.pins = []; // { el, x, y, z, elev, kind, item }
    this.selectedPoi = null;

    // Camera flight & playback state
    this.flight = null;
    this.isFlying = false;
    this.isFpv = false;
    this.flyProgress = 0;
    this.flySpeed = 1.0;

    // Visibility toggles
    this.showPois = true;
    this.showSprings = true;
    this.showPeaks = true;

    this.profileCanvas = $('#profile-canvas');
    this.profileCtx = this.profileCanvas.getContext('2d');
    this.raycaster = new THREE.Raycaster();
    this.pointerNdc = new THREE.Vector2();
    this._lastTelemetryMs = 0;

    this.init().catch(err => {
      console.error(err);
      setProgress(100, `Erro ao carregar: ${err.message}`);
    });
  }

  async init() {
    setProgress(10, 'Baixando trilha GPX e previsão 21–23 Dez...');
    const [trailRes, weatherRes] = await Promise.all([
      fetch('data/trail_data.json'),
      fetch('data/weather_snapshot.json'),
    ]);
    this.data = await trailRes.json();
    const weatherSnap = await weatherRes.json();

    // Three.js Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1526);

    this.camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 4, 65000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.minDistance = 28;
    this.controls.maxDistance = 16500;
    this.controls.zoomSpeed = 1.15;

    // Terrain
    this.terrain = new GredosTerrain(this.data.meta);
    await this.terrain.init(setProgress);
    this.scene.add(this.terrain.group);

    setProgress(88, 'Modelando abrigos em 3D, fontes e trilha...');
    this.structures = new GredosStructures(this.terrain, this.data);
    this.scene.add(this.structures.group);

    this.trail = new GredosTrail(this.terrain, this.data);
    this.scene.add(this.trail.group);

    this.weather = new GredosWeather(this.scene, this.terrain, weatherSnap);
    this.weather.applyState();

    // Initial dramatic overview looking South from Navalperal valley toward Circo de Gredos & Almanzor
    this.setOverviewCamera(false);

    // Populate UI & Pins
    this._buildSidebarLists();
    this._buildPins();
    this._bindEvents();
    this._renderWeatherUI();
    this._resizeProfile();
    this._drawProfile();

    // Collapse left drawer on small screens so the mountain fills the phone immediately
    if (window.innerWidth <= 920) {
      $('#left-drawer').classList.add('collapsed');
    }

    // Fetch live updated Open-Meteo forecast silently in background
    this.weather.refreshLiveForecast(() => {
      this._renderWeatherUI();
      if (this.weather.state.mode === 'forecast') {
        this.weather.applyState();
      }
    });

    setProgress(100, 'Pronto!');
    setTimeout(() => $('#loader').classList.add('done'), 220);

    // Expose safe handle for verification / debugging
    window.__gredos = this;

    this._animate();
  }

  setOverviewCamera(animate = true) {
    // Framed from North-East looking South-West across the whole circular + Circo de Gredos
    const target = new THREE.Vector3(350, this.terrain.elevToY(1720), 1250);
    const pos = new THREE.Vector3(2450, this.terrain.elevToY(4450), -6100);
    if (animate) {
      this.flyTo(target, pos, 1.2);
    } else {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
    }
  }

  flyTo(targetVec, camPosVec, duration = 1.25) {
    this.isFlying = false;
    this.isFpv = false;
    this._updatePlayButtons();
    this.flight = {
      startTime: performance.now(),
      duration: duration * 1000,
      fromPos: this.camera.position.clone(),
      toPos: camPosVec.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: targetVec.clone(),
    };
  }

  focusSpot(spot, closeup = false) {
    const y = this.terrain.getYAt(spot.x, spot.z);
    const target = new THREE.Vector3(spot.x, y + (closeup ? 5 : 22), spot.z);

    // Align close-up camera cleanly in front of the 3D refuge facade (+Z rotated by rotY) so door, windows & roof shine!
    const dist = closeup ? 68 : 880;
    const height = closeup ? 30 : 440;
    let camX, camZ;
    if (closeup && typeof spot.rotY === 'number') {
      const frontAngle = spot.rotY + 0.45;
      camX = spot.x + Math.sin(frontAngle) * dist;
      camZ = spot.z + Math.cos(frontAngle) * dist;
    } else {
      const angle = spot.id === 'ref-elola' ? 0.55 : (spot.id === 'reguero-llano' || spot.id === 'ref-reguero-llano' ? 0.85 : 0.4);
      camX = spot.x + Math.sin(angle) * dist;
      camZ = spot.z + (closeup ? Math.cos(angle) * dist : -Math.cos(angle) * dist);
    }
    const camGround = this.terrain.getYAt(camX, camZ);
    const camPos = new THREE.Vector3(camX, Math.max(y + height, camGround + 22), camZ);
    this.flyTo(target, camPos, closeup ? 1.15 : 1.1);

    if (typeof spot.trackIdx === 'number' && spot.trackIdx >= 0 && spot.offTrackM < 300) {
      this.flyProgress = spot.trackIdx / (this.data.track.length - 1);
      this.trail.setBeaconAtProgress(this.flyProgress);
      this._drawProfile();
    }

    this._openPoiCard(spot);
  }

  focusDay(dayNum) {
    this.trail.setActiveDay(dayNum);
    $$('.day-pill').forEach(b => b.classList.toggle('active', Number(b.dataset.day) === dayNum));

    if (dayNum === 0) {
      this.setOverviewCamera(true);
      return;
    }

    const d = this.data.days.find(x => x.day === dayNum);
    if (!d) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sumY = 0, cnt = 0;
    for (let i = d.startIdx; i <= d.endIdx; i++) {
      const p = this.data.track[i];
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      sumY += this.terrain.getYAt(p.x, p.z);
      cnt++;
    }
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const cy = sumY / cnt;
    const span = Math.max(maxX - minX, maxZ - minZ, 1800);

    const target = new THREE.Vector3(cx, cy, cz);
    const camPos = new THREE.Vector3(cx + span * 0.42, cy + span * 0.58, cz - span * 0.78);
    this.flyTo(target, camPos, 1.2);

    // Sync weather date selector to that day automatically
    this.weather.state.dayIdx = dayNum - 1;
    if (dayNum === 1) this.weather.state.hour = 8.0; // Departure at 08:00 on Dec 21!
    else this.weather.state.hour = 11.0;
    this.weather.applyState();
    this._renderWeatherUI();
  }

  _buildSidebarLists() {
    // Tab 1: 3 Days
    const daysPane = $('#tab-days');
    daysPane.innerHTML = this.data.days.map(d => `
      <div class="list-card" data-focus-day="${d.day}">
        <div class="lc-top">
          <div class="lc-title"><span class="day-swatch" style="background:${d.color}"></span>${d.label}</div>
          <span class="mono" style="font-size:11px;color:#fff">${d.distKm.toFixed(1)} km</span>
        </div>
        <div class="lc-meta mono">
          <span>Saída ${d.startTime}</span>
          <span>+${d.gainM}m / -${d.lossM}m</span>
          <span>${d.minEle}–${d.maxEle}m</span>
        </div>
        <div class="lc-desc">${d.route}</div>
      </div>
    `).join('') + `
      <div class="list-card" style="cursor:default;background:rgba(251,191,36,0.08);border-color:rgba(251,191,36,0.25)">
        <div class="lc-title" style="color:#fde68a">Notas importantes do Wikiloc</div>
        <div class="lc-desc">
          • <b>Água:</b> pouquíssimas fontes no Dia 1 e pouca sombra — saia abastecido de Navalperal.<br>
          • <b>Garganta de las Pozas (Dia 1):</b> após a Puente de Roncesvalles, se não achar o trilho, suba pelas pedras do rio até a cascata e ganhe a margem esquerda.<br>
          • <b>Descida Laguna Grande → Roncesvalles:</b> trecho mais técnico da circular; siga os totens de pedra (hitos) e o GPS.
        </div>
      </div>
    `;

    // Tab 2: POIs (Parking + 6 Wikiloc POIs + Day 2 Bivouac)
    $('#tab-pois').innerHTML = this.data.pois.map(p => `
      <div class="list-card" data-poi-id="${p.id}">
        <div class="lc-top">
          <div class="lc-title"><span class="lc-num">${p.num}</span>${p.name}</div>
        </div>
        <div class="lc-meta mono">
          <span>km ${p.km.toFixed(1)}</span>
          <span>${Math.round(p.ele)} m</span>
          <span>Dia ${p.day}</span>
        </div>
        <div class="lc-desc">${p.note}</div>
      </div>
    `).join('');

    // Tab 3: 3D Refuges
    $('#tab-refuges').innerHTML = this.data.refuges.map(r => `
      <div class="list-card" data-refuge-id="${r.id}">
        <div class="lc-top">
          <div class="lc-title"><span class="lc-num" style="background:rgba(251,191,36,0.22);color:#fde68a">3D</span>${r.name}</div>
          <span class="mono" style="font-size:11px;color:#fde68a">${Math.round(r.ele)} m</span>
        </div>
        <div class="lc-meta"><span>${r.capacity}</span></div>
        <div class="lc-desc">${r.note}</div>
      </div>
    `).join('');

    // Tab 4: Water Sources (Fontes)
    const cav = this.data.pois.find(p => p.id === 'fuente-cavadores');
    const allSprings = [...(cav ? [cav] : []), ...this.data.springs];
    $('#tab-springs').innerHTML = allSprings.map(s => `
      <div class="list-card" data-spring-id="${s.id}">
        <div class="lc-top">
          <div class="lc-title"><span class="lc-num" style="background:rgba(56,189,248,0.22);color:#7dd3fc">💧</span>${s.name}</div>
          <span class="mono" style="font-size:11px;color:#7dd3fc">${Math.round(s.ele)} m</span>
        </div>
        <div class="lc-meta mono"><span>próximo ao km ${s.km.toFixed(1)}</span><span>${s.offTrackM > 60 ? `${s.offTrackM}m da trilha` : 'na trilha'}</span></div>
        <div class="lc-desc">${s.note}</div>
      </div>
    `).join('');

    // Wire list clicks
    daysPane.querySelectorAll('[data-focus-day]').forEach(el => {
      el.addEventListener('click', () => this.focusDay(Number(el.dataset.focusDay)));
    });
    $('#tab-pois').querySelectorAll('[data-poi-id]').forEach(el => {
      el.addEventListener('click', () => {
        const spot = this.data.pois.find(p => p.id === el.dataset.poiId);
        if (spot) this.focusSpot(spot, false);
      });
    });
    $('#tab-refuges').querySelectorAll('[data-refuge-id]').forEach(el => {
      el.addEventListener('click', () => {
        const spot = this.data.refuges.find(r => r.id === el.dataset.refugeId);
        if (spot) this.focusSpot(spot, true); // Fly straight to 3D close-up!
      });
    });
    $('#tab-springs').querySelectorAll('[data-spring-id]').forEach(el => {
      el.addEventListener('click', () => {
        const spot = allSprings.find(s => s.id === el.dataset.springId);
        if (spot) this.focusSpot(spot, true);
      });
    });
  }

  _buildPins() {
    this.labelsLayer.innerHTML = '';
    this.pins = [];

    const addPin = (spot, kind, badgeText, labelText, yOffset = 30, priority = 2) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `pin-3d pin-${kind}`;
      el.innerHTML = kind === 'peak'
        ? `▲ ${labelText} <span class="mono" style="opacity:0.78">${spot.ele}m</span>`
        : `<span class="pin-dot">${badgeText}</span><span>${labelText}</span>`;

      if (kind !== 'peak') {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.focusSpot(spot, kind === 'refuge' || kind === 'spring');
        });
      }
      this.labelsLayer.appendChild(el);
      this.pins.push({ el, x: spot.x, z: spot.z, elev: spot.ele, yOffset, kind, priority, item: spot });
    };

    // Route POIs (highest priority = 1)
    for (const p of this.data.pois) {
      const shortName = p.name.split(' (')[0].replace('Punto más alto — ', '').replace(' e Piscina Natural', '');
      const kind = p.category === 'refuge' ? 'refuge' : (p.category === 'spring' ? 'spring' : (p.category === 'camp' ? 'camp' : 'poi'));
      addPin(p, kind, p.num, shortName, 36, 1);
    }

    // Extra 3D Refuges not already in POIs (priority = 2, Chozo Patillas = 3 so it pops in on zoom!)
    for (const r of this.data.refuges) {
      if (r.id === 'ref-reguero-llano') continue;
      const prio = r.id === 'ref-patillas' ? 3 : 2;
      addPin(r, 'refuge', '⌂', r.name.replace('Refugio ', 'Ref. '), 34, prio);
    }

    // Extra Springs (priority = 3)
    for (const s of this.data.springs) {
      addPin(s, 'spring', '💧', s.name, 26, 3);
    }

    // Iconic Peaks (priority = 4, except Almanzor = 2)
    for (const pk of this.data.peaks) {
      addPin(pk, 'peak', '▲', pk.name, 48, pk.name === 'Pico Almanzor' ? 2 : 4);
    }
  }

  _syncPoiCardPosition() {
    const rightOpen = !$('#right-drawer').classList.contains('collapsed');
    $('#poi-card').classList.toggle('shift-left', rightOpen && window.innerWidth > 820);
  }

  _openPoiCard(spot) {
    this.selectedPoi = spot;
    const card = $('#poi-card');
    if (window.innerWidth <= 820) {
      $('#left-drawer').classList.add('collapsed');
      $('#right-drawer').classList.add('collapsed');
    }
    card.classList.remove('hidden');
    this._syncPoiCardPosition();

    const catMap = {
      start: 'Início / Fim · Wikiloc',
      bridge: 'Ponte & Poço · Wikiloc',
      waterfall: 'Cascata · Wikiloc',
      refuge: 'Abrigo 3D Modelado',
      spring: 'Fonte de Água',
      summit: 'Ponto Mais Alto · Wikiloc',
      viewpoint: 'Mirante · Wikiloc',
      camp: 'Pernoite Dia 2 (Estimado)',
    };
    $('#poi-badge').textContent = catMap[spot.category] || 'Ponto da Rota';
    $('#poi-title').textContent = spot.name;

    const stats = [];
    if (typeof spot.ele === 'number') stats.push(`Alt: ${Math.round(spot.ele)} m`);
    if (typeof spot.km === 'number') stats.push(`km ${spot.km.toFixed(1)}`);
    if (spot.day) stats.push(`Dia ${spot.day}`);
    if (spot.capacity) stats.push(spot.capacity);
    $('#poi-stats').innerHTML = stats.map(s => `<span>${s}</span>`).join('');

    $('#poi-note').textContent = spot.note || '';
    const tipEl = $('#poi-tip');
    if (spot.tip) {
      tipEl.textContent = spot.tip;
      tipEl.classList.remove('hidden');
    } else {
      tipEl.classList.add('hidden');
    }
  }

  _bindEvents() {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this._resizeProfile();
      this._drawProfile();
    });

    // Cancel camera animation when user drags/wheels manually
    this.controls.addEventListener('start', () => {
      this.flight = null;
      if (this.isFlying) {
        this.isFlying = false;
        this._updatePlayButtons();
      }
    });

    // Drawers
    $('#btn-toggle-left').addEventListener('click', () => {
      $('#left-drawer').classList.toggle('collapsed');
      if (window.innerWidth <= 820) $('#right-drawer').classList.add('collapsed');
    });
    $('#btn-close-left').addEventListener('click', () => $('#left-drawer').classList.add('collapsed'));
    $('#btn-weather').addEventListener('click', () => {
      $('#right-drawer').classList.toggle('collapsed');
      if (window.innerWidth <= 820) $('#left-drawer').classList.add('collapsed');
      this._syncPoiCardPosition();
    });
    $('#btn-close-right').addEventListener('click', () => {
      $('#right-drawer').classList.add('collapsed');
      this._syncPoiCardPosition();
    });

    // Left drawer tabs
    $$('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
        $$('.tab-pane').forEach(p => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
      });
    });

    // Day pills
    $$('.day-pill').forEach(btn => {
      btn.addEventListener('click', () => this.focusDay(Number(btn.dataset.day)));
    });

    // Map layer switch
    $$('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        const layer = btn.dataset.layer;
        this.terrain.setLayerMode(layer);
        $('#slope-legend').classList.toggle('hidden', layer !== 'slope');
      });
    });

    // Visibility & Scale checkboxes
    $('#chk-pois').addEventListener('change', e => { this.showPois = e.target.checked; });
    $('#chk-springs').addEventListener('change', e => { this.showSprings = e.target.checked; });
    $('#chk-peaks').addEventListener('change', e => { this.showPeaks = e.target.checked; });
    $('#chk-exag').addEventListener('change', e => {
      const f = e.target.checked ? 1.5 : 1.0;
      this.terrain.setExaggeration(f);
      this.structures.refreshHeights();
      this.trail.refreshHeights();
      this.trail.setBeaconAtProgress(this.flyProgress);
      const pill = $('#scale-pill');
      pill.textContent = f === 1.0 ? '1:1 REAL' : '1.5× RELEVO';
      pill.classList.toggle('exag', f !== 1.0);
    });

    // Playback & FPV & Reset
    $('#btn-fly').addEventListener('click', () => {
      this.isFlying = !this.isFlying;
      if (this.isFlying) {
        this.flight = null;
        if (this.flyProgress >= 0.995) this.flyProgress = 0;
      }
      this._updatePlayButtons();
    });
    $('#btn-fpv').addEventListener('click', () => {
      this.isFpv = !this.isFpv;
      if (this.isFpv) {
        this.isFlying = true;
        this.flight = null;
        if (this.flyProgress >= 0.995) this.flyProgress = 0;
      }
      this._updatePlayButtons();
    });
    $('#btn-reset').addEventListener('click', () => this.setOverviewCamera(true));
    $('#compass-rose').addEventListener('click', () => this.setOverviewCamera(true));

    $$('.spd-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.spd-btn').forEach(b => b.classList.toggle('active', b === btn));
        this.flySpeed = parseFloat(btn.dataset.speed);
      });
    });

    // POI floating card buttons
    $('#poi-card-close').addEventListener('click', () => $('#poi-card').classList.add('hidden'));
    $('#poi-closeup').addEventListener('click', () => {
      if (this.selectedPoi) this.focusSpot(this.selectedPoi, true);
    });
    $('#poi-next').addEventListener('click', () => {
      const list = this.data.pois;
      const idx = list.findIndex(p => this.selectedPoi && p.id === this.selectedPoi.id);
      const next = list[(idx + 1) % list.length];
      this.focusSpot(next, false);
    });

    // Weather controls
    $$('.wmode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.weather.state.mode = btn.dataset.wmode;
        this.weather.applyState();
        this._renderWeatherUI();
      });
    });
    $('#btn-clear-weather').addEventListener('click', () => {
      this.weather.state.mode = 'clear';
      this.weather.applyState();
      this._renderWeatherUI();
    });

    $$('.date-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.weather.state.dayIdx = Number(btn.dataset.wday);
        this.weather.applyState();
        this._renderWeatherUI();
      });
    });

    $('#sl-hour').addEventListener('input', e => {
      this.weather.state.hour = parseFloat(e.target.value);
      this.weather.applyState();
      this._renderWeatherUI();
    });

    $$('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.weather.state.hour = parseFloat(btn.dataset.hour);
        this.weather.applyState();
        this._renderWeatherUI();
      });
    });

    const enterManual = () => { this.weather.state.mode = 'manual'; };
    $('#sl-snow').addEventListener('input', e => {
      enterManual();
      this.weather.state.snowAmount = parseFloat(e.target.value) / 100;
      this.weather.applyState();
      this._renderWeatherUI();
    });
    $('#sl-snowline').addEventListener('input', e => {
      enterManual();
      this.weather.state.snowLine = parseFloat(e.target.value);
      this.weather.applyState();
      this._renderWeatherUI();
    });
    $('#sl-clouds').addEventListener('input', e => {
      enterManual();
      this.weather.state.overcast = parseFloat(e.target.value) / 100;
      this.weather.applyState();
      this._renderWeatherUI();
    });
    $('#sl-wind').addEventListener('input', e => {
      enterManual();
      this.weather.state.windKmh = parseFloat(e.target.value);
      this.weather.applyState();
      this._renderWeatherUI();
    });
    $$('.precip-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        enterManual();
        this.weather.state.precipType = btn.dataset.precip;
        if (btn.dataset.precip !== 'none' && this.weather.state.overcast < 0.45) {
          this.weather.state.overcast = btn.dataset.precip === 'blizzard' ? 0.92 : 0.72;
        }
        if ((btn.dataset.precip === 'snow' || btn.dataset.precip === 'blizzard') && this.weather.state.snowAmount < 0.35) {
          this.weather.state.snowAmount = btn.dataset.precip === 'blizzard' ? 0.85 : 0.55;
        }
        this.weather.applyState();
        this._renderWeatherUI();
      });
    });

    $$('.scen-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        enterManual();
        const sc = btn.dataset.scen;
        if (sc === 'winter_sun') {
          this.weather.state.snowAmount = 0.78;
          this.weather.state.snowLine = 1650;
          this.weather.state.overcast = 0.14;
          this.weather.state.precipType = 'none';
          this.weather.state.windKmh = 18;
          this.weather.state.hour = 10.5;
        } else if (sc === 'blizzard') {
          this.weather.state.snowAmount = 0.92;
          this.weather.state.snowLine = 1400;
          this.weather.state.overcast = 0.92;
          this.weather.state.precipType = 'blizzard';
          this.weather.state.windKmh = 58;
          this.weather.state.hour = 13.0;
        } else if (sc === 'rain_fog') {
          this.weather.state.snowAmount = 0.18;
          this.weather.state.snowLine = 1950;
          this.weather.state.overcast = 0.86;
          this.weather.state.precipType = 'rain';
          this.weather.state.windKmh = 28;
          this.weather.state.hour = 12.0;
        }
        this.weather.applyState();
        this._renderWeatherUI();
      });
    });

    // Elevation profile collapse & scrub
    $('#btn-collapse-profile').addEventListener('click', () => {
      const bar = $('#profile-bar');
      bar.classList.toggle('minimized');
      $('#btn-collapse-profile').textContent = bar.classList.contains('minimized') ? '▴' : '▾';
    });

    let scrubbing = false;
    const scrubFromEvent = (clientX, flyCamera = false) => {
      const rect = this.profileCanvas.getBoundingClientRect();
      const t = THREE.MathUtils.clamp((clientX - rect.left) / rect.width, 0, 1);
      this.flyProgress = t;
      const s = this.trail.setBeaconAtProgress(t);
      this._drawProfile();
      this._updateProfileCursorText(s);
      if (flyCamera) {
        const target = new THREE.Vector3(s.x, s.y + 15, s.z);
        const camPos = new THREE.Vector3(s.x + 420, s.y + 320, s.z - 520);
        this.flyTo(target, camPos, 0.85);
      }
    };

    this.profileCanvas.addEventListener('pointerdown', e => {
      scrubbing = true;
      this.isFlying = false;
      this._updatePlayButtons();
      this.profileCanvas.setPointerCapture(e.pointerId);
      scrubFromEvent(e.clientX, false);
    });
    this.profileCanvas.addEventListener('pointermove', e => {
      if (scrubbing) scrubFromEvent(e.clientX, false);
    });
    this.profileCanvas.addEventListener('pointerup', e => {
      if (scrubbing) {
        scrubbing = false;
        scrubFromEvent(e.clientX, true);
      }
    });

    // Hover terrain telemetry (desktop)
    this.canvas.addEventListener('pointermove', e => {
      const now = performance.now();
      if (now - this._lastTelemetryMs < 90 || window.innerWidth <= 820) return;
      this._lastTelemetryMs = now;
      this.pointerNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.pointerNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      const hits = this.raycaster.intersectObject(this.terrain.mesh);
      if (hits.length > 0) {
        const pt = hits[0].point;
        const ele = this.terrain.getElevationAt(pt.x, pt.z);
        const slp = this.terrain.getSlopeAt(pt.x, pt.z);
        $('#tel-ele').textContent = `Alt ${Math.round(ele)} m`;
        $('#tel-slope').textContent = `Incl. ${Math.round(slp)}°`;
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      if (e.code === 'Space') { e.preventDefault(); $('#btn-fly').click(); }
      else if (e.key === 'r' || e.key === 'R') this.setOverviewCamera(true);
      else if (e.key === '1') this.focusDay(1);
      else if (e.key === '2') this.focusDay(2);
      else if (e.key === '3') this.focusDay(3);
      else if (e.key === '0') this.focusDay(0);
    });
  }

  _updatePlayButtons() {
    $('#btn-fly').classList.toggle('active', this.isFlying && !this.isFpv);
    $('#btn-fly-label').textContent = this.isFlying ? 'Pausar' : 'Voo';
    $('#btn-fpv').classList.toggle('active', this.isFpv);
  }

  _renderWeatherUI() {
    const s = this.weather.state;
    const fc = this.weather.getForecastAt(s.dayIdx, s.hour);
    const dayLabels = ['Dia 1 (21 Dez)', 'Dia 2 (22 Dez)', 'Dia 3 (23 Dez)'];

    $$('.wmode-btn').forEach(b => b.classList.toggle('active', b.dataset.wmode === s.mode));
    $$('.date-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.wday) === s.dayIdx));

    // Top bar chip
    const chip = $('#btn-weather');
    chip.classList.remove('forecast', 'manual');
    if (s.mode === 'clear') {
      $('#weather-chip-label').textContent = 'Clima · Limpo';
    } else if (s.mode === 'forecast') {
      chip.classList.add('forecast');
      $('#weather-chip-label').textContent = `Real · ${Math.round(fc.refuge.temp)}°C · ${describeWmo(fc.summit.code)}`;
    } else {
      chip.classList.add('manual');
      const pNames = { none: 'Seco', rain: 'Chuva', snow: 'Neve', blizzard: 'Nevasca' };
      $('#weather-chip-label').textContent = `Sim · ${Math.round(s.snowAmount * 100)}% neve · ${pNames[s.precipType]}`;
    }

    $('#weather-reset-row').classList.toggle('hidden', s.mode === 'clear');

    // Forecast summary card
    $('#fc-badge').textContent = this.weather.isLive ? 'Open-Meteo AO VIVO · 21–23 Dez' : 'Open-Meteo · 21–23 Dez';
    $('#fc-summary').textContent = describeWmo(fc.summit.code);
    $('#fc-bands').innerHTML = `
      <div class="fc-band">
        <div class="fc-band-lbl">Vale 1.230m</div>
        <div class="fc-band-temp mono">${fc.valley.temp.toFixed(1)}°C</div>
        <div class="fc-band-sub">Sens. ${fc.valley.feels.toFixed(0)}°</div>
      </div>
      <div class="fc-band">
        <div class="fc-band-lbl">Refúgio 1.905m</div>
        <div class="fc-band-temp mono" style="color:${fc.refuge.temp <= 0 ? '#7dd3fc' : '#fff'}">${fc.refuge.temp.toFixed(1)}°C</div>
        <div class="fc-band-sub">Sens. ${fc.refuge.feels.toFixed(0)}°</div>
      </div>
      <div class="fc-band">
        <div class="fc-band-lbl">Topo 2.175m</div>
        <div class="fc-band-temp mono" style="color:${fc.summit.temp <= 0 ? '#7dd3fc' : '#fff'}">${fc.summit.temp.toFixed(1)}°C</div>
        <div class="fc-band-sub">Vento ${Math.round(fc.summit.wind)} km/h</div>
      </div>
    `;
    $('#fc-meta').innerHTML = `
      Nuvens: <b>${Math.round(fc.refuge.clouds)}%</b> · Precip. dia: <b>${fc.dailyPrecip.toFixed(1)} mm</b> · Cota 0°C: <b>${Math.round(fc.refuge.freezeLevel)} m</b> · Rajadas: <b>${Math.round(fc.summit.gusts)} km/h</b>
    `;

    // Time & Solar info
    $('#sl-hour').value = s.hour;
    $('#time-readout').textContent = `${dayLabels[s.dayIdx]} · ${fmtHour(s.hour)} CET`;
    const elevStr = s.sunElevationDeg >= 0 ? `+${s.sunElevationDeg.toFixed(1)}°` : `${s.sunElevationDeg.toFixed(1)}° (crepúsculo)`;
    $('#sun-info').textContent = `Nascer ${fc.sunrise} · Pôr ${fc.sunset} · Elev. solar ${elevStr}`;

    // Sliders synced to current state
    $('#sl-snow').value = Math.round(s.snowAmount * 100);
    $('#val-snow').textContent = `${Math.round(s.snowAmount * 100)}%`;
    $('#sl-snowline').value = s.snowLine;
    $('#val-snowline').textContent = `${Math.round(s.snowLine).toLocaleString('pt-BR')} m`;
    $('#sl-clouds').value = Math.round(s.overcast * 100);
    $('#val-clouds').textContent = `${Math.round(s.overcast * 100)}%`;
    $('#sl-wind').value = Math.round(s.windKmh);
    $('#val-wind').textContent = `${Math.round(s.windKmh)} km/h`;

    const pLabels = { none: 'Nenhuma', rain: 'Chuva', snow: 'Neve', blizzard: 'Nevasca' };
    $('#val-precip').textContent = pLabels[s.precipType];
    $$('.precip-btn').forEach(b => b.classList.toggle('active', b.dataset.precip === s.precipType));
  }

  _updateProfileCursorText(s) {
    const fc = this.weather.getForecastAt(this.weather.state.dayIdx, this.weather.state.hour);
    // Interpolate temperature linearly by altitude between valley (1230m) and summit (2175m)
    const frac = THREE.MathUtils.clamp((s.ele - 1230) / (2175 - 1230), 0, 1.15);
    const temp = THREE.MathUtils.lerp(fc.valley.temp, fc.summit.temp, frac);
    $('#profile-cursor').textContent = `Dia ${s.day} · km ${s.km.toFixed(1)} · ${Math.round(s.ele)} m · incl. ${s.grade > 0 ? '+' : ''}${s.grade.toFixed(0)}% · ~${temp.toFixed(1)}°C`;
  }

  _resizeProfile() {
    const wrap = this.profileCanvas.parentElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.profileCanvas.width = Math.max(200, Math.floor(wrap.clientWidth * dpr));
    this.profileCanvas.height = Math.max(48, Math.floor(wrap.clientHeight * dpr));
    this.profileCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _drawProfile() {
    const ctx = this.profileCtx;
    const w = this.profileCanvas.parentElement.clientWidth;
    const h = this.profileCanvas.parentElement.clientHeight;
    if (!w || !h || !this.data) return;

    ctx.clearRect(0, 0, w, h);
    const padL = 34, padR = 10, padT = 10, padB = 16;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const minE = 1180, maxE = 2240;
    const totalKm = this.data.meta.totalDistKm;

    const toX = km => padL + (km / totalKm) * pw;
    const toY = ele => padT + ph - ((ele - minE) / (maxE - minE)) * ph;

    // Horizontal grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.fillStyle = 'rgba(152,170,198,0.75)';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;
    for (const e of [1300, 1700, 2100]) {
      const y = toY(e);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(`${e}`, 2, y + 3);
    }

    // Draw each day segment
    for (const d of this.data.days) {
      ctx.beginPath();
      const first = this.data.track[d.startIdx];
      ctx.moveTo(toX(first.km), toY(minE));
      for (let i = d.startIdx; i <= d.endIdx; i++) {
        const p = this.data.track[i];
        ctx.lineTo(toX(p.km), toY(p.ele));
      }
      const last = this.data.track[d.endIdx];
      ctx.lineTo(toX(last.km), toY(minE));
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
      grad.addColorStop(0, d.color + '55');
      grad.addColorStop(1, d.color + '06');
      ctx.fillStyle = grad;
      ctx.fill();

      // Top line
      ctx.beginPath();
      for (let i = d.startIdx; i <= d.endIdx; i++) {
        const p = this.data.track[i];
        if (i === d.startIdx) ctx.moveTo(toX(p.km), toY(p.ele));
        else ctx.lineTo(toX(p.km), toY(p.ele));
      }
      ctx.strokeStyle = d.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // POI dots along profile
    for (const poi of this.data.pois) {
      if (poi.km <= 0.1) continue;
      const x = toX(poi.km), y = toY(poi.ele);
      ctx.fillStyle = poi.category === 'refuge' ? '#fbbf24' : (poi.category === 'spring' ? '#38bdf8' : '#ffffff');
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill();
    }

    // Km labels along bottom
    ctx.fillStyle = 'rgba(152,170,198,0.7)';
    for (let km = 0; km <= 30; km += 5) {
      ctx.fillText(`${km}km`, toX(km) - 10, h - 3);
    }

    // Active hiker cursor line
    const cur = this.trail.sampleAtProgress(this.flyProgress);
    const cx = toX(cur.km), cy = toY(cur.ele);
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, h - padB); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();
  }

  _updatePins() {
    const w = window.innerWidth, h = window.innerHeight;
    const camPos = this.camera.position;
    const v = new THREE.Vector3();
    const occupied = [];

    // Sort by priority first, then closest distance so primary Wikiloc POIs always win cleanly
    const sorted = this.pins.map(p => {
      const py = this.terrain.getYAt(p.x, p.z) + p.yOffset;
      const d = camPos.distanceTo(new THREE.Vector3(p.x, py, p.z));
      return { p, py, d };
    }).sort((a, b) => (a.p.priority - b.p.priority) || (a.d - b.d));

    for (const { p, py, d } of sorted) {
      const visibleKind =
        (p.kind === 'peak' && this.showPeaks) ||
        (p.kind === 'spring' && this.showSprings) ||
        ((p.kind === 'poi' || p.kind === 'refuge' || p.kind === 'camp') && this.showPois);

      if (!visibleKind || (p.kind === 'spring' && d > 9500) || (p.kind === 'peak' && d > 16000)) {
        p.el.style.display = 'none';
        continue;
      }

      v.set(p.x, py, p.z).project(this.camera);
      if (v.z > 1 || v.x < -1.05 || v.x > 1.05 || v.y < -1.05 || v.y > 1.05) {
        p.el.style.display = 'none';
        continue;
      }

      const sx = (v.x * 0.5 + 0.5) * w;
      const sy = (-v.y * 0.5 + 0.5) * h;

      // Clean screen-space declutter box (zero overlapping pills!)
      const boxW = p.kind === 'peak' ? 128 : 152;
      const boxH = 29;
      let overlaps = false;
      for (const o of occupied) {
        if (Math.abs(sx - o.x) < (boxW + o.w) * 0.48 && Math.abs(sy - o.y) < boxH) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) {
        p.el.style.display = 'none';
        continue;
      }
      occupied.push({ x: sx, y: sy, w: boxW });

      p.el.style.display = 'inline-flex';
      p.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%, -100%)`;
      p.el.style.opacity = d > 11000 ? '0.65' : '1';
    }
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const elapsed = this.clock.elapsedTime;

    // Smooth camera flight
    if (this.flight) {
      const t = Math.min(1, (performance.now() - this.flight.startTime) / this.flight.duration);
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(this.flight.fromPos, this.flight.toPos, ease);
      this.controls.target.lerpVectors(this.flight.fromTarget, this.flight.toTarget, ease);
      if (t >= 1) this.flight = null;
    }

    // Flythrough or 1st-Person Hiker Cam
    if (this.isFlying) {
      this.flyProgress += dt * 0.0115 * this.flySpeed;
      if (this.flyProgress >= 1) {
        this.flyProgress = 1;
        this.isFlying = false;
        this._updatePlayButtons();
      }
      const s = this.trail.setBeaconAtProgress(this.flyProgress);
      this._drawProfile();
      this._updateProfileCursorText(s);

      if (this.isFpv) {
        // Eye-level hiker camera (~14m above trail so terrain polygon doesn't clip near plane while feeling grounded!)
        const eyePos = new THREE.Vector3(s.x, s.y + 18, s.z);
        const lookAt = eyePos.clone().add(s.tangent.clone().multiplyScalar(220));
        lookAt.y = Math.max(lookAt.y, this.terrain.getYAt(lookAt.x, lookAt.z) + 12);
        this.camera.position.lerp(eyePos, 0.14);
        this.controls.target.lerp(lookAt, 0.14);
      } else {
        // Cinematic Chase Cam trailing slightly behind and above the hiker
        const back = s.tangent.clone().multiplyScalar(-520);
        const side = new THREE.Vector3(-s.tangent.z, 0, s.tangent.x).normalize().multiplyScalar(220);
        const desiredPos = new THREE.Vector3(s.x + back.x + side.x, s.y + 340, s.z + back.z + side.z);
        const desiredTarget = new THREE.Vector3(s.x, s.y + 20, s.z);
        this.camera.position.lerp(desiredPos, 0.06);
        this.controls.target.lerp(desiredTarget, 0.08);
      }
    }

    // Keep camera safely above real terrain surface so user never clips underground
    const camGround = this.terrain.getYAt(this.camera.position.x, this.camera.position.z);
    if (this.camera.position.y < camGround + 12) {
      this.camera.position.y = camGround + 12;
    }

    this.controls.update();

    // Update compass heading
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const headingDeg = Math.atan2(dir.x, -dir.z) * 180 / Math.PI;
    $('#compass-rose').style.transform = `rotate(${-headingDeg.toFixed(1)}deg)`;

    // Update subsystems
    this.structures.update(dt, elapsed, this.camera.position, this.weather.state);
    this.trail.update(elapsed, this.camera.position);
    this.weather.update(dt, elapsed, this.camera.position);
    this._updatePins();

    this.renderer.render(this.scene, this.camera);
  }
}

new GredosApp();
