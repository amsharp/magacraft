// Day/night cycle: gradient sky dome, orbiting sun & moon, fading stars,
// drifting clouds, and fog that blends with the horizon. Cheesy patriotic blue by day.
import * as THREE from "three";

// Keyframe palette by time-of-day phase. We lerp between the nearest two.
// t in [0,1): 0=midnight, 0.25=sunrise, 0.5=noon, 0.75=sunset.
const SKY_TOP = {       // zenith color
  night: new THREE.Color(0x05060f),
  dawn:  new THREE.Color(0x3a4a8a),
  day:   new THREE.Color(0x1d6fe8), // vivid all-American blue
  dusk:  new THREE.Color(0x4a3a7a),
};
const SKY_BOTTOM = {    // horizon color
  night: new THREE.Color(0x0a0c1a),
  dawn:  new THREE.Color(0xff7a3c), // sunrise orange/pink
  day:   new THREE.Color(0x9fd0ff),
  dusk:  new THREE.Color(0xff5a4a), // sunset red/orange
};

const ORBIT_RADIUS = 420;   // how far sun/moon sit from origin
const DOME_RADIUS = 500;    // sky dome radius (just outside the orbit)
const STAR_COUNT = 900;

// Scratch.
const _c1 = new THREE.Color();
const _c2 = new THREE.Color();
const _horizon = new THREE.Color();

export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.clock = 0; // internal time accumulator for cloud drift

    // --- Sky dome: a big inward-facing sphere with a vertical vertex-color gradient. ---
    const domeGeo = new THREE.SphereGeometry(DOME_RADIUS, 32, 16);
    const domeMat = new THREE.MeshBasicMaterial({
      side: THREE.BackSide,
      vertexColors: true,
      depthWrite: false,   // never occlude the world
      fog: false,
    });
    const vcount = domeGeo.attributes.position.count;
    domeGeo.setAttribute(
      "color",
      new THREE.BufferAttribute(new Float32Array(vcount * 3), 3)
    );
    this.dome = new THREE.Mesh(domeGeo, domeMat);
    this.dome.renderOrder = -1; // draw behind everything
    this.dome.frustumCulled = false;
    scene.add(this.dome);
    // Cache normalized height (-1..1) per vertex for gradient lerp.
    this._domeY = new Float32Array(vcount);
    const posAttr = domeGeo.attributes.position;
    for (let i = 0; i < vcount; i++) {
      this._domeY[i] = THREE.MathUtils.clamp(posAttr.getY(i) / DOME_RADIUS, -1, 1);
    }

    // --- Lights ---
    // Sun: main directional light (also drives shadows).
    this.sun = new THREE.DirectionalLight(0xffffff, 1.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 1000;
    const sc = this.sun.shadow.camera;
    sc.left = -80; sc.right = 80; sc.top = 80; sc.bottom = -80;
    this.sun.shadow.bias = -0.0005;
    scene.add(this.sun);
    scene.add(this.sun.target);

    // Moon: dim cool directional fill for nighttime.
    this.moon = new THREE.DirectionalLight(0x99bbff, 0.0);
    scene.add(this.moon);
    scene.add(this.moon.target);

    // Hemisphere light: sky/ground ambient that tracks day/night.
    this.hemi = new THREE.HemisphereLight(0xbfe3ff, 0x4a4636, 0.6);
    scene.add(this.hemi);

    // --- Sun disc (emissive sphere). ---
    this.sunDisc = new THREE.Mesh(
      new THREE.SphereGeometry(22, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xfff2c0, fog: false, depthWrite: false })
    );
    this.sunDisc.renderOrder = 0;
    scene.add(this.sunDisc);

    // --- Moon disc. ---
    this.moonDisc = new THREE.Mesh(
      new THREE.SphereGeometry(16, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xeaeaf2, fog: false, depthWrite: false })
    );
    scene.add(this.moonDisc);

    // --- Star field (Points), faded in at night. ---
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      // Random points on the upper hemisphere of a large sphere.
      const u = Math.random() * Math.PI * 2;
      const v = Math.random();           // bias toward visible sky
      const r = DOME_RADIUS * 0.95;
      const y = v * 0.9 + 0.05;          // keep mostly above horizon
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      starPos[i * 3] = Math.cos(u) * rad * r;
      starPos[i * 3 + 1] = y * r;
      starPos[i * 3 + 2] = Math.sin(u) * rad * r;
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({
        color: 0xffffff,
        size: 2.2,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        fog: false,
      })
    );
    this.stars.frustumCulled = false;
    scene.add(this.stars);

    // --- Clouds: flattened white boxes drifting high in the sky. ---
    this.clouds = new THREE.Group();
    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      fog: false,
    });
    for (let i = 0; i < 14; i++) {
      // Each cloud is a small cluster of flattened boxes for a puffy silhouette.
      const cloud = new THREE.Group();
      const puffs = 3 + Math.floor(Math.random() * 3);
      for (let p = 0; p < puffs; p++) {
        const w = 18 + Math.random() * 26;
        const d = 14 + Math.random() * 20;
        const puff = new THREE.Mesh(new THREE.BoxGeometry(w, 5, d), cloudMat);
        puff.position.set((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 24);
        cloud.add(puff);
      }
      cloud.position.set(
        (Math.random() - 0.5) * 700,
        120 + Math.random() * 70,
        (Math.random() - 0.5) * 700
      );
      cloud.userData.drift = 1 + Math.random() * 2.5;       // x-speed
      cloud.userData.span = 360 + Math.random() * 120;      // wrap distance
      this.clouds.add(cloud);
    }
    this.cloudMat = cloudMat;
    scene.add(this.clouds);

    // --- Fog: exponential so the horizon melts into the sky. ---
    this.scene.fog = new THREE.FogExp2(0x9fd0ff, 0.0016);

    // Initialize at noon.
    this.update(0.5);
  }

  // Expose the sun directional light so the integrator can confirm shadows/lighting.
  get sunLight() {
    return this.sun;
  }

  // Pick the two surrounding phase keyframes for a [0,1) time and lerp factor between them.
  // Phases sit at: midnight 0.0, sunrise 0.25, noon 0.5, sunset 0.75, (wrap to midnight 1.0).
  _phaseLerp(t, table) {
    const stops = [
      [0.0, table.night],
      [0.25, table.dawn],
      [0.5, table.day],
      [0.75, table.dusk],
      [1.0, table.night],
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return _c1.copy(c0).lerp(c1, f).clone();
      }
    }
    return table.day.clone();
  }

  // t = time-of-day in [0,1). Drives colors, light, sun/moon orbit, stars, clouds, fog.
  // Must never throw (called every frame).
  update(t) {
    try {
      t = ((t % 1) + 1) % 1; // normalize into [0,1)
      this.clock += 0.016;   // approximate frame step for cloud drift

      // "Daylight" factor: 1 at noon, 0 at night, smooth around sunrise/sunset.
      // sunHeight follows the orbit; remap to a 0..1 brightness.
      const ang = (t - 0.25) * Math.PI * 2; // t=0.25 -> sun at horizon rising
      const sunY = Math.sin(ang);           // -1 (midnight) .. 1 (noon)
      const day = THREE.MathUtils.clamp((sunY + 0.15) / 0.6, 0, 1); // night<->day blend
      const night = 1 - day;

      // --- Sky dome gradient ---
      _c1.copy(this._phaseLerp(t, SKY_TOP));
      _c2.copy(this._phaseLerp(t, SKY_BOTTOM));
      const colAttr = this.dome.geometry.attributes.color;
      for (let i = 0; i < this._domeY.length; i++) {
        // Map vertex height (-1..1) to a 0..1 mix from horizon to zenith.
        const h = THREE.MathUtils.smoothstep(this._domeY[i], -0.1, 0.6);
        _horizon.copy(_c2).lerp(_c1, h);
        colAttr.setXYZ(i, _horizon.r, _horizon.g, _horizon.b);
      }
      colAttr.needsUpdate = true;

      // --- Background + fog blend toward the horizon color ---
      _horizon.copy(_c2).lerp(_c1, 0.35);
      this.scene.background = this.scene.background || new THREE.Color();
      this.scene.background.copy(_horizon);
      if (this.scene.fog) this.scene.fog.color.copy(_horizon);

      // --- Sun & moon orbit (opposite each other across the sky) ---
      const sx = Math.cos(ang) * ORBIT_RADIUS;
      const sy = Math.sin(ang) * ORBIT_RADIUS;
      this.sun.position.set(sx, sy, ORBIT_RADIUS * 0.25);
      this.sun.target.position.set(0, 0, 0);
      this.sunDisc.position.copy(this.sun.position).multiplyScalar(DOME_RADIUS / ORBIT_RADIUS * 0.9);

      // Moon is opposite the sun.
      this.moon.position.set(-sx, -sy, -ORBIT_RADIUS * 0.25);
      this.moon.target.position.set(0, 0, 0);
      this.moonDisc.position.copy(this.moon.position).multiplyScalar(DOME_RADIUS / ORBIT_RADIUS * 0.9);

      // --- Sun light color/intensity: warm & dim near horizon, bright white at noon. ---
      const horizonWarm = THREE.MathUtils.clamp(1 - Math.abs(sunY) * 1.4, 0, 1); // 1 near horizon
      _c1.set(0xffffff).lerp(_c2.set(0xff7b3a), horizonWarm * 0.8);
      this.sun.color.copy(_c1);
      this.sun.intensity = 1.15 * day;
      this.sunDisc.visible = sunY > -0.25;
      this.sunDisc.material.color.copy(_c1);

      // --- Moonlight: faint cool fill at night. ---
      this.moon.intensity = 0.18 * night;
      this.moonDisc.visible = sunY < 0.25;
      this.moonDisc.material.opacity = night;

      // --- Hemisphere ambient tracks day/night ---
      this.hemi.intensity = 0.25 + 0.55 * day;
      _c1.set(0xbfe3ff).lerp(_c2.set(0x0a1230), night);
      this.hemi.color.copy(_c1);

      // --- Stars fade in at night ---
      this.stars.material.opacity = THREE.MathUtils.clamp((night - 0.25) / 0.5, 0, 1);
      this.stars.visible = this.stars.material.opacity > 0.01;

      // --- Clouds: gentle drift + fade out at night, faint patriotic tint by day. ---
      this.cloudMat.opacity = 0.2 + 0.65 * day;
      _c1.set(0xffffff).lerp(_c2.set(0xc9dcff), 0.12 * day); // faint blue tint
      this.cloudMat.color.copy(_c1);
      for (const cloud of this.clouds.children) {
        cloud.position.x += cloud.userData.drift * 0.016;
        const half = cloud.userData.span;
        if (cloud.position.x > half) cloud.position.x = -half;
      }
    } catch (e) {
      // Swallow any per-frame math error to keep the render loop alive.
    }
  }

  dispose() {
    const objs = [this.dome, this.sunDisc, this.moonDisc, this.stars];
    for (const o of objs) {
      if (!o) continue;
      this.scene.remove(o);
      o.geometry && o.geometry.dispose();
      o.material && o.material.dispose();
    }
    if (this.clouds) {
      this.clouds.traverse((m) => m.geometry && m.geometry.dispose());
      this.scene.remove(this.clouds);
    }
    [this.sun, this.moon, this.hemi].forEach((l) => l && this.scene.remove(l));
  }
}
