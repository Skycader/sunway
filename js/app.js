(() => {
  const { t, num } = I18N;
  const DEG = Math.PI / 180;
  const $ = id => document.getElementById(id);

  // ================== НЕБО (вид наблюдателя) ==================
  const canvas = $('sky');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 1.0, 3000);
  // Зум ×1 = поле зрения человека по длинной стороне экрана (бинокулярное, ~120°).
  // Шире прямолинейная проекция не умеет: к 180° картинка растягивается до бесконечности.
  const EYE_FOV = 120;
  const ZOOM_MIN = 1, ZOOM_MAX = 1200;
  let zoom = 1, zoomSliding = false;
  function longFov() { return 2 * Math.atan(Math.tan(EYE_FOV / 2 * DEG) / zoom) / DEG; }
  function applyZoom() {
    const half = longFov() / 2 * DEG;
    // camera.fov в three.js — вертикальный угол; длинная сторона может быть и горизонтальной
    camera.fov = camera.aspect >= 1 ? 2 * Math.atan(Math.tan(half) / camera.aspect) / DEG : 2 * half / DEG;
    camera.updateProjectionMatrix();
    skyMat.uniforms.uPix.value = camera.fov * DEG / Math.max(1, innerHeight);
  }
  camera.rotation.order = 'YXZ';
  let yaw = 0, pitch = 0.32; // yaw 0 = смотрим на юг (-Z)

  // Система координат неба: +Y — зенит, -Z — юг, +Z — север, +X — запад, -X — восток
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uSun: { value: new THREE.Vector3(0, 1, 0) }, uMarker: { value: 0 }, uPix: { value: 0.002 } },
    vertexShader: `
      varying vec3 vDir;
      void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform vec3 uSun;
      uniform float uMarker;
      uniform float uPix;   // угол одного пикселя, рад
      varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float h = uSun.y;
        float day = smoothstep(-0.12, 0.25, h);
        float t = clamp(d.y, 0.0, 1.0);

        vec3 zen = mix(vec3(0.004,0.008,0.025), vec3(0.13,0.34,0.80), day);
        vec3 hor = mix(vec3(0.025,0.04,0.09),  vec3(0.64,0.79,0.95), day);
        vec3 col = mix(hor, zen, pow(t, 0.45));

        float cosS = dot(d, uSun);
        float twi = exp(-pow(h / 0.14, 2.0));
        float toward = pow(cosS * 0.5 + 0.5, 3.0);
        float band = exp(-t * 5.0);
        col += vec3(1.0, 0.40, 0.12) * twi * toward * band * 0.95;
        col += vec3(0.45, 0.18, 0.40) * twi * band * 0.18;

        float sunVis = smoothstep(-0.04, 0.01, h);
        vec3 sunCol = mix(vec3(1.0,0.45,0.18), vec3(1.0,0.97,0.9), smoothstep(0.0, 0.25, h));
        // ореол не должен выгорать в белое пятно, иначе на глаз Солнце кажется крупнее своих 32′
        float angS = length(d - uSun);
        col += sunCol * pow(max(cosS,0.0), 60.0) * 0.30 * sunVis;
        col += sunCol * exp(-angS / 0.012) * 0.28 * sunVis;
        col = min(col, vec3(0.93));

        if (d.y < 0.0) {
          vec3 g = mix(vec3(0.008,0.010,0.014), vec3(0.15,0.19,0.13), day);
          g += vec3(0.30,0.12,0.04) * twi * toward * 0.25;
          col = mix(g, hor, exp(d.y * 40.0));
        } else {
          // диск всегда ярче ореола вокруг: у горизонта тёплый жёлто-оранжевый, днём почти белый
          // реальный угловой радиус Солнца 0,2666° (диаметр ≈ 0,53°); хорда |d − s| ≈ угол без потери точности float
          float ang = length(d - uSun);
          float disc = 1.0 - smoothstep(0.004654 - uPix, 0.004654 + uPix, ang);
          vec3 discCol = mix(vec3(1.0, 0.78, 0.50), vec3(1.0, 0.98, 0.94), smoothstep(0.0, 0.3, h)) * 1.3;
          col = mix(col, max(col, discCol), disc);
        }
        // указатель солнца под горизонтом: тусклое кольцо с точкой, без свечения
        if (uMarker > 0.5 && h < 0.0) {
          float a = acos(clamp(cosS, -1.0, 1.0));
          float ring = smoothstep(0.0035, 0.0012, abs(a - 0.024));
          float dotc = smoothstep(0.0055, 0.0035, a);
          col = mix(col, vec3(0.80, 0.68, 0.48), max(ring, dotc) * 0.75);
        }
        gl_FragColor = vec4(col, 1.0);
      }`
  });
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(1000, 64, 32), skyMat);
  skyDome.renderOrder = -1;   // небо первым: ландшафт с буфером глубины рисуется поверх
  scene.add(skyDome);

  // звёзды: настоящий каталог (js/stars-data.js, HYG, эпоха J2000)
  const R = 900;
  const N = STAR_COUNT;
  const raw = Uint8Array.from(atob(STAR_B64), c => c.charCodeAt(0));
  const dv = new DataView(raw.buffer);
  const pos = new Float32Array(N * 3), size = new Float32Array(N), bri = new Float32Array(N), tint = new Float32Array(N * 3), starMag = new Float32Array(N);
  // показатель цвета B−V → RGB: от голубых (−0,3) через белые и жёлтые к красным (1,8)
  const BV_STOPS = [[-0.3, 0.62, 0.72, 1.0], [0.0, 0.80, 0.86, 1.0], [0.3, 0.96, 0.96, 1.0], [0.6, 1.0, 0.95, 0.84], [1.0, 1.0, 0.82, 0.62], [1.4, 1.0, 0.68, 0.45], [1.8, 1.0, 0.55, 0.35]];
  function bvColor(bv, out, o) {
    bv = Math.max(BV_STOPS[0][0], Math.min(BV_STOPS[BV_STOPS.length - 1][0], bv));
    let i = 0; while (i < BV_STOPS.length - 2 && bv > BV_STOPS[i + 1][0]) i++;
    const A = BV_STOPS[i], B = BV_STOPS[i + 1], f = (bv - A[0]) / (B[0] - A[0]);
    out[o] = A[1] + (B[1] - A[1]) * f; out[o + 1] = A[2] + (B[2] - A[2]) * f; out[o + 2] = A[3] + (B[3] - A[3]) * f;
  }
  for (let i = 0; i < N; i++) {
    const ra = dv.getUint16(i * 6, true) / 65536 * Math.PI * 2;
    const dec = dv.getInt16(i * 6 + 2, true) / 32767 * Math.PI / 2;
    const mag = raw[i * 6 + 4] / 20 - 2, bv = dv.getInt8(i * 6 + 5) / 40;
    pos[i*3]   = -Math.cos(dec) * Math.sin(ra) * R;
    pos[i*3+1] =  Math.sin(dec) * R;
    pos[i*3+2] = -Math.cos(dec) * Math.cos(ra) * R;
    const t = Math.max(0, Math.min(1, (6.5 - mag) / 8));
    size[i] = 1.3 + 3.8 * Math.pow(t, 1.5);
    bri[i] = 0.3 + 0.7 * Math.pow(t, 0.7);
    starMag[i] = mag;
    bvColor(bv, tint, i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  starGeo.setAttribute('aBri', new THREE.BufferAttribute(bri, 1));
  starGeo.setAttribute('aColor', new THREE.BufferAttribute(tint, 3));
  const starMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uNight: { value: 0 }, uPR: { value: renderer.getPixelRatio() }, uHorizon: { value: 1 }, uScale: { value: 1 }, uMoon: { value: new THREE.Vector3(0, 1, 0) }, uMoonK: { value: 0 } },
    vertexShader: `
      attribute float aSize; attribute float aBri; attribute vec3 aColor;
      varying float vB; varying float vY; varying vec3 vC; varying float vDim;
      uniform float uPR; uniform float uScale; uniform vec3 uMoon; uniform float uMoonK;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vY = normalize(wp.xyz).y; vB = aBri; vC = aColor;
        vDim = 1.0 - uMoonK * (0.4 + 0.6 * pow(max(dot(normalize(position), uMoon), 0.0), 8.0));   // свет Луны глушит слабые звёзды, сильнее рядом с ней
        gl_PointSize = aSize * uPR * uScale;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform float uNight; uniform float uHorizon; varying float vB; varying float vY; varying vec3 vC; varying float vDim;
      void main(){
        if (uHorizon > 0.5 && vY < 0.0) discard;
        float r = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, r) * vB * uNight * mix(1.0, smoothstep(0.0, 0.06, vY), uHorizon) * vDim;
        gl_FragColor = vec4(vC, a);
      }`
  });
  const tilt = new THREE.Group();
  const spin = new THREE.Group();
  spin.add(new THREE.Points(starGeo, starMat));
  // Млечный Путь: карта плотности звёзд в галактических координатах (js/milkyway-data.js) + аналитические
  // диск, балдж, Большая Трещина и зернистость. Сфера внутри `spin`, поэтому вращается вместе со звёздами.
  const mwTex = new THREE.Texture();
  mwTex.flipY = false; mwTex.generateMipmaps = false;
  mwTex.wrapS = THREE.RepeatWrapping; mwTex.wrapT = THREE.ClampToEdgeWrapping;
  mwTex.minFilter = mwTex.magFilter = THREE.LinearFilter;
  const mwImg = new Image();
  mwImg.onload = () => { mwTex.image = mwImg; mwTex.needsUpdate = true; };
  mwImg.src = MW_PNG;
  const mwMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uMW: { value: mwTex }, uNight: starMat.uniforms.uNight, uBMax: { value: MW_B_MAX }, uGain: { value: 0.36 }, uHorizon: { value: 1 }, uMoon: starMat.uniforms.uMoon, uMoonK: starMat.uniforms.uMoonK },
    vertexShader: `
      varying vec3 vDir; varying float vY;
      void main(){
        vDir = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vY = normalize(wp.xyz).y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D uMW; uniform float uNight; uniform float uBMax; uniform float uGain; uniform float uHorizon; uniform vec3 uMoon; uniform float uMoonK;
      varying vec3 vDir; varying float vY;
      float h3(vec3 p){ p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float vnoise(vec3 x){
        vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }
      void main(){
        if ((uHorizon > 0.5 && vY < 0.0) || uNight < 0.01) discard;
        vec3 d = normalize(vDir);
        vec3 e = vec3(-d.z, -d.x, d.y);                                   // экваториальный единичный вектор
        // экваториальные → галактические (J2000): x на центр Галактики, z на северный полюс
        vec3 g = vec3(dot(vec3(-0.0548755604, -0.8734370902, -0.4838350155), e),
                      dot(vec3( 0.4941094279, -0.4448296300,  0.7469822445), e),
                      dot(vec3(-0.8676661490, -0.1980763734,  0.4559837762), e));
        float l = atan(g.y, g.x), b = asin(clamp(g.z, -1.0, 1.0));
        float ld = degrees(l), bd = degrees(b);
        float tex = texture2D(uMW, vec2(fract(l / 6.2831853), bd / (2.0 * uBMax) + 0.5)).r * smoothstep(uBMax, uBMax - 8.0, abs(bd));
        float disk  = exp(-abs(bd) / 10.0);
        float bulge = 1.8 * exp(-pow(ld / 24.0, 2.0) - pow(bd / 9.0, 2.0));
        // Большая Трещина (Лебедь — Стрелец) и Угольный Мешок у Южного Креста
        float rift = max(exp(-pow((ld - 18.0) / 48.0, 2.0)), 0.7 * exp(-pow((ld + 58.0) / 16.0, 2.0)));
        float lane = exp(-pow((bd - 0.6) / 2.2, 2.0)) * rift;
        float clouds = fbm(d * 9.0 + 3.7), grain = fbm(d * 55.0);
        float I = (disk * 0.9 + bulge) * (0.35 + 1.1 * tex) * (0.65 + 0.7 * clouds) * (0.8 + 0.4 * grain);
        I *= 1.0 - 0.7 * lane * smoothstep(0.25, 0.7, clouds + 0.15);
        I *= mix(1.0, smoothstep(0.02, 0.3, vY), uHorizon);               // у горизонта свет гасит атмосфера
        I *= 1.0 - uMoonK * (0.55 + 0.45 * pow(max(dot(d, uMoon), 0.0), 4.0));
        float warm = exp(-pow(ld / 40.0, 2.0)) * exp(-pow(bd / 14.0, 2.0));
        vec3 col = mix(vec3(0.70, 0.80, 1.0), vec3(1.0, 0.86, 0.68), warm);
        gl_FragColor = vec4(col * I * uGain * uNight, 1.0);
      }`
  });
  const mwDome = new THREE.Mesh(new THREE.SphereGeometry(950, 64, 32), mwMat);
  mwDome.frustumCulled = false;
  spin.add(mwDome);

  // Луна на небе наблюдателя: диск настоящего размера в звёздной сфере (между звёздами и наблюдателем) + ореол
  const moonTex = MoonKit.texture();
  const moonMat = MoonKit.material(moonTex);
  const moonGeo = new THREE.SphereGeometry(1, 64, 48);
  const skyMoon = new THREE.Mesh(moonGeo, moonMat);
  skyMoon.renderOrder = 5; skyMoon.frustumCulled = false;
  const moonGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture([[0, 'rgba(215,228,255,.6)'], [0.1, 'rgba(205,220,255,.25)'], [0.35, 'rgba(175,195,255,.07)'], [1, 'rgba(150,170,255,0)']]),
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  }));
  moonGlow.renderOrder = 4; moonGlow.scale.setScalar(170);
  spin.add(skyMoon, moonGlow);
  tilt.add(spin);
  scene.add(tilt);
  const landscape = createLandscape(scene, renderer);
  
  // ---------- подписи звёзд: кольцо, от него наклонная линия и название на полке ----------
  const labels = $('labels'), lctx = labels.getContext('2d'), starLabelsOn = $('starLabels');
  const starPos = new THREE.Vector3();
  let markStar = -1, markUntil = 0, focusing = false, focusMoon = false, trackPlane = false;
  // пока наведены на Солнце, Луну или самолёт, перетаскивание не сбрасывает наведение, а смещает угол обзора относительно цели
  const trackOff = { yaw: 0, pitch: 0 }, OFF_YAW = 0.9, OFF_PITCH = 0.7;   // выбранная в поиске звезда и плавный наведение камеры
  const LBL = { ring: 6, diag: 14, lift: 3 };
  function drawStarLabels(night) {
    const dpr = Math.min(devicePixelRatio, 2), W = labels.clientWidth, H = labels.clientHeight;
    if (labels.width !== Math.round(W * dpr) || labels.height !== Math.round(H * dpr)) { labels.width = Math.round(W * dpr); labels.height = Math.round(H * dpr); }
    const c = lctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    drawTargetLock(c, W, H);
    if (markStar >= 0 && performance.now() > markUntil) markStar = -1;
    const fade = THREE.MathUtils.smoothstep(zoom, 1.25, 1.7) * THREE.MathUtils.smoothstep(night, 0.35, 0.9);
    const enabled = starLabelsOn.checked && fade > 0.01;
    if (!enabled && markStar < 0) return;
    // чем сильнее зум, тем более тусклые звёзды подписываем
    const maxMag = 0.3 + 2.2 * Math.log2(zoom / 1.25);
    const idx = I18N.lang === 'ru' ? 2 : 1;
    c.font = '600 12px Manrope, system-ui, sans-serif';
    c.textBaseline = 'alphabetic';
    const placed = [];
    const hit = (x0, y0, x1, y1) => placed.some(r => x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]);
    // выбранная в поиске звезда подписывается всегда и первой, остальные — по яркости и зуму
    const order = markStar >= 0 ? [STAR_NAMES.find(n => n[0] === markStar), ...STAR_NAMES.filter(n => n[0] !== markStar)] : STAR_NAMES;
    for (const n of order) {
      const i = n[0], forced = i === markStar;
      if (!forced && (!enabled || starMag[i] > maxMag)) continue;   // имена отсортированы по яркости
      starPos.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(spin.matrixWorld);
      if (!forced && starPos.y < R * 0.03) continue;      // ниже горизонта и в дымке у самой земли
      starPos.project(camera);
      if (starPos.z >= 1 || Math.abs(starPos.x) > 1 || Math.abs(starPos.y) > 1) continue;
      const sx = (starPos.x + 1) / 2 * W, sy = (1 - starPos.y) / 2 * H;
      const text = n[idx], tw = c.measureText(text).width;
      // пробуем четыре положения: вниз-вправо, вверх-вправо, вниз-влево, вверх-влево
      for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const p1x = sx + dx * (LBL.ring * 0.7 + LBL.diag), p1y = sy + dy * (LBL.ring * 0.7 + LBL.diag);
        const p2x = p1x + dx * (tw + 10);
        const x0 = Math.min(p1x, p2x), x1 = Math.max(p1x, p2x), y0 = p1y - 16, y1 = p1y + 3;
        if (x0 < 4 || x1 > W - 4 || y0 < 4 || y1 > H - 4 || hit(x0, y0, x1, y1)) continue;
        placed.push([x0 - 4, y0 - 2, x1 + 4, y1 + 2]);
        c.globalAlpha = forced ? 1 : fade;
        c.strokeStyle = 'rgba(170,198,236,.7)'; c.lineWidth = 1;
        c.beginPath(); c.arc(sx, sy, LBL.ring, 0, Math.PI * 2); c.stroke();
        c.beginPath();
        c.moveTo(sx + dx * LBL.ring * 0.7, sy + dy * LBL.ring * 0.7); c.lineTo(p1x, p1y); c.lineTo(p2x, p1y); c.stroke();
        c.fillStyle = '#e4eeff'; c.textAlign = dx > 0 ? 'left' : 'right';
        c.fillText(text, p1x + dx * 5, p1y - LBL.lift);
        break;
      }
    }
    c.globalAlpha = 1;
  }

  // ================== АСТРОНОМИЯ (упрощённая) ==================
  // H_g — часовой угол солнца на Гринвиче, dec — склонение солнца
  const solar = ms => Astro.solar(ms);           // js/astro.js: ряды Мееса, год берётся из даты
  const xAxis = new THREE.Vector3(1, 0, 0);
  function skySun(sol, latDeg, lonDeg) {
    const H = sol.Hg + lonDeg * DEG;
    const v = new THREE.Vector3(Math.cos(sol.dec) * Math.sin(H), Math.sin(sol.dec), -Math.cos(sol.dec) * Math.cos(H));
    v.applyAxisAngle(xAxis, Math.PI / 2 - latDeg * DEG);
    return { dir: v, lst: H + sol.raSun };
  }

  // ================== СОСТОЯНИЕ ==================
  const slider = $('speed');
  // Модель знает день года (сезон), год и время суток. Год влияет почти только на фазу Луны: цикл 29,53 суток не
  // укладывается в год, поэтому одна и та же дата в разные годы даёт разные фазы. Время идёт по кругу внутри дня.
  let simYear = new Date().getUTCFullYear();
  let YEAR0 = Date.UTC(simYear, 0, 1);
  const DAY = 864e5;
  const mod = (v, m) => ((v % m) + m) % m;
  const _now = new Date();
  // дата (doy) и время суток (todLoc) — МЕСТНЫЕ в поясе наблюдателя; в UTC (simTime) их переводит setSim.
  // Так полночь и смена даты бывают там же, где на часах наблюдателя, и ползунок времени не перескакивает на сутки.
  let target = 1, speed = 1, paused = false;
  const observer = { lat: 50, lon: Math.max(-180, Math.min(180, -new Date().getTimezoneOffset() / 4)) };
  const zoneH = () => Math.round(observer.lon / 15);
  const _loc = new Date(Date.now() + zoneH() * 3.6e6);
  let doy = Math.min(364, Math.round((Date.UTC(simYear, _loc.getUTCMonth(), _loc.getUTCDate()) - YEAR0) / DAY));
  let todLoc = mod(Date.now() + zoneH() * 3.6e6, DAY), lastZone = zoneH();
  let simTime = YEAR0 + doy * DAY + todLoc - zoneH() * 3.6e6;
  const setSim = () => { simTime = YEAR0 + doy * DAY + todLoc - lastZone * 3.6e6; };

  const MAX_EXP = 4;
  let fmtNum, fmtTime, fmtDay;
  function makeFormats() {
    const loc = t('locale');
    fmtNum = new Intl.NumberFormat(loc);
    fmtTime = new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
    fmtDay = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  }
  makeFormats();

  function fmtDur(s) {
    if (s < 60) return num(s.toFixed(1)) + ' ' + t('unitS');
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = Math.round(s % 60);
    return ((h ? h + ' ' + t('unitH') + ' ' : '') + (m ? m + ' ' + t('unitMin') + ' ' : '') + (!h && sec ? sec + ' ' + t('unitS') : '')).trim();
  }
  // долгота светового дня (часы) на широте при склонении dec, с учётом рефракции (−0,833°)
  function daylightHours(latDeg, dec) {
    const la = latDeg * DEG;
    const c = (Math.sin(-0.833 * DEG) - Math.sin(la) * Math.sin(dec)) / (Math.cos(la) * Math.cos(dec));
    if (c >= 1) return 0;
    if (c <= -1) return 24;
    return 2 * Math.acos(c) / DEG / 15;
  }
  // ---------- вес человека 70 кг при ускоренном вращении Земли ----------
  // При ×1 — нормальная сила тяжести эллипсоида WGS84 (формула Сомильяны): она уже учитывает
  // и сплюснутость Земли, и центробежную силу от настоящего вращения. Из неё выделяем чистую
  // гравитацию, а центробежную часть пересчитываем для вращения в X раз быстрее.
  const W0 = 7.292115e-5, G0 = 9.80665, MASS = 70;
  const WGS_A = 6378137, WGS_E2 = 0.00669437999013;
  function weightKg(latDeg, X) {
    const sl = Math.sin(latDeg * DEG), cl = Math.cos(latDeg * DEG);
    const gNormal = 9.7803253359 * (1 + 0.00193185265241 * sl * sl) / Math.sqrt(1 - WGS_E2 * sl * sl);
    const N = WGS_A / Math.sqrt(1 - WGS_E2 * sl * sl);          // радиус кривизны; N·cos(φ) — расстояние до оси
    const cent1 = W0 * W0 * N * cl * cl;                          // вертикальная центробежная при ×1
    const gEff = gNormal + cent1 - X * X * cent1;                  // гравитация − центробежная при ×X
    return { kg: MASS * gEff / G0, gEff };
  }
  function fmtKg(v) {
    const a = Math.abs(v);
    const str = a < 1000 ? num(a.toFixed(2)) : fmtNum.format(Math.round(a));
    return (v < 0 ? '−' : '') + str;
  }
  function updDaylen() {
    const el = $('daylen');
    let wl = $('weightLine');
    if (!wl) {
      el.textContent = '';
      wl = document.createElement('span'); wl.id = 'weightLine'; wl.className = 'zoomline';
      el.append(wl, document.createElement('br'), document.createElement('span'));
    }
    const w = weightKg(observer.lat, speed);
    wl.textContent = t('weight')(fmtKg(w.kg)) + (w.gEff <= 0 ? ' · ' + t('weightless') : '');
    wl.title = t('weightTip');
    wl.classList.toggle('danger', w.gEff <= 0);
    el.lastChild.textContent = dayLenText(target);
  }

  // ---------- панель масштаба: камера с объективом, ползунок и числа; значения плавно «догоняют» зум ----------
  const zVal = $('zoomVal'), zFovV = $('zoomFovV'), zSunV = $('zoomSunV'), zRange = $('zoomRange'), zCam = $('zoomCam');
  let zShown = zoom;
  const setText = (e, v) => { if (e.textContent !== v) e.textContent = v; };
  const fmtDeg = v => (v < 10 ? v.toFixed(v < 1 ? 2 : 1) : Math.round(v).toString()).replace('.', t('decimal'));
  zRange.addEventListener('pointerdown', () => { zoomSliding = true; });
  addEventListener('pointerup', () => { zoomSliding = false; });
  zRange.addEventListener('input', () => { zoom = ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, zRange.value / 1000); applyZoom(); });
  function tickZoomUi(dt) {
    zShown += (zoom - zShown) * (1 - Math.exp(-dt * 12));
    if (Math.abs(zoom - zShown) < 0.0015 * zoom) zShown = zoom;
    const span = Math.log(ZOOM_MAX / ZOOM_MIN);
    const zpos = Math.log(zoom / ZOOM_MIN) / span, spos = Math.log(zShown / ZOOM_MIN) / span;
    setText(zVal, '×' + (zShown < 10 ? num(zShown.toFixed(1)) : String(Math.round(zShown))));
    // поле зрения по длинной стороне экрана и видимый размер Солнца с увеличением: 2·atan(зум · tg 16′)
    setText(zFovV, fmtDeg(2 * Math.atan(Math.tan(EYE_FOV / 2 * DEG) / zShown) / DEG) + '°');
    setText(zSunV, fmtDeg(2 * Math.atan(zShown * Math.tan(0.2666 * DEG)) / DEG) + '°');
    if (!zoomSliding) zRange.value = Math.round(zpos * 1000);
    zRange.style.setProperty('--p', (zpos * 100).toFixed(1) + '%');
    zRange.setAttribute('aria-label', t('zoomLabel'));
    moonMat.uniforms.uDetail.value = THREE.MathUtils.smoothstep(zShown, 40, 500);   // вблизи добавляем мелкое зерно: текстура Луны 2k сама по себе уже мылится
    zCam.style.setProperty('--zs', (0.12 + 0.88 * spos).toFixed(3));      // объектив «выезжает» по мере увеличения
  }
  function dayLenText(mult) {
    const sol = solar(simTime);
    const dh = daylightHours(observer.lat, sol.dec);
    let day;
    if (dh === 0) day = t('polarNight');
    else if (dh === 24) day = t('polarDay');
    else day = t('daylightIn')(fmtDur(dh * 3600 / mult)) + ' (' + Math.round(dh / 24 * 100) + '%)';   // доля светлой части суток
    return t('dayIn')(fmtDur(86400 / mult)) + '\n' + day;
  }
  const speedKnob = $('speedKnob');
  function onSlider() {
    const p = +slider.value / 1000;
    const raw = Math.pow(10, p * MAX_EXP);
    target = raw < 10 ? Math.round(raw * 10) / 10 : raw < 100 ? Math.round(raw) : Math.round(raw / 10) * 10;
    slider.style.setProperty('--p', (p * 100) + '%');
    speedKnob.style.setProperty('--pf', p);
    updDaylen();
  }
  slider.addEventListener('input', onSlider);
  onSlider();

  const ticksEl = $('ticks');
  const tickVals = [1, 10, 60, 100, 1000, 3600, 10000];
  function placeTicks() {
    ticksEl.innerHTML = '';
    const w = slider.clientWidth, thumb = 26;
    const narrow = w < 520;
    tickVals.forEach(v => {
      if (narrow && (v === 60 || v === 3600)) return;
      const s = document.createElement('span');
      s.textContent = '×' + fmtNum.format(v);
      if (v === 60) s.title = t('tickMin');
      if (v === 3600) s.title = t('tickHour');
      s.style.left = (thumb / 2 + Math.log10(v) / MAX_EXP * (w - thumb)) + 'px';
      ticksEl.appendChild(s);
    });
  }

  // ---------- время суток (местное, пояс по долготе) ----------
  const todIn = $('tod');
  let todActive = false;
  todIn.addEventListener('input', () => {
    todLoc = mod(+todIn.value * 60000, DAY);
    setSim();
  });
  todIn.addEventListener('pointerdown', () => { todActive = true; });
  addEventListener('pointerup', () => { todActive = false; });
  // полоса под ползунком: ночь / сумерки / день для текущей широты и дня года
  let todKey = '';
  function paintTodTrack(sol) {
    const key = observer.lat.toFixed(1) + '|' + observer.lon.toFixed(1) + '|' + doy + '|' + simYear;
    if (key === todKey) return;
    todKey = key;
    const la = observer.lat * DEG, z = zoneH();
    const noonLocal = 12 - observer.lon / 15 - sol.eot / 60 + z;
    const night = [13, 20, 48], twi = [214, 110, 70], gold = [240, 190, 110], day = [120, 175, 232];
    const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
    const stops = [];
    for (let i = 0; i <= 96; i++) {
      const t = i / 4;
      const H = (t - noonLocal) * 15 * DEG;
      const alt = Math.asin(Math.sin(la) * Math.sin(sol.dec) + Math.cos(la) * Math.cos(sol.dec) * Math.cos(H)) / DEG;
      let c;
      if (alt <= -12) c = night;
      else if (alt <= 0) c = mix(night, twi, (alt + 12) / 12);
      else if (alt <= 8) c = mix(gold, day, alt / 8);
      else c = day;
      stops.push(`rgb(${c}) ${(t / 24 * 100).toFixed(2)}%`);
    }
    todIn.style.setProperty('--tg', `linear-gradient(to right, ${stops.join(',')})`);
  }

  // ---------- день года ----------
  const doyIn = $('doy'), monthsEl = $('months');
  doyIn.value = doy;
  function syncDoy() {
    const decl = solar(simTime).dec / DEG;
    $('doyLabel').textContent = fmtDay.format(new Date(YEAR0 + doy * DAY));
    const dl = $('declLabel');
    dl.textContent = 'δ ' + (decl >= 0 ? '+' : '−') + num(Math.abs(decl).toFixed(1)) + '°';
    dl.dataset.tip = t('declTip');
    $('season').classList.toggle('south', observer.lat < 0);
  }
  // ---------- мини-карта в мини-карте: орбита Земли, вид с северного полюса эклиптики ----------
  const orbitC = $('orbit'), octx = orbitC.getContext('2d');
  let orbitTimer = 0, doyHeld = false;
  // долгота Земли на орбите: 0° у Солнца в точке весеннего равноденствия (~20 марта), Земля — напротив
  const earthAng = d => (360 * (d - 79) / 365.25 + 180) * DEG;
  function drawOrbit() {
    const S = orbitC.clientWidth; if (!S) return;
    const dpr = Math.min(devicePixelRatio, 2);
    if (orbitC.width !== Math.round(S * dpr)) { orbitC.width = orbitC.height = Math.round(S * dpr); }
    const c = octx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, S, S);
    const cx = S / 2, cy = S / 2, R = S * 0.34;
    const css = getComputedStyle($('season'));
    const col = k => css.getPropertyValue(k).trim() || '#fff';
    // орбита, раскрашенная по сезонам (меняет цвета для южного полушария вместе с ползунком)
    c.lineWidth = 3; c.lineCap = 'butt';
    [[79, 172, '--spr'], [172, 265, '--sum'], [265, 355, '--aut'], [355, 444, '--win']].forEach(([a, b, k]) => {
      c.strokeStyle = col(k); c.globalAlpha = 0.85;
      c.beginPath(); c.arc(cx, cy, R, -earthAng(a), -earthAng(b), true); c.stroke();
    });
    c.globalAlpha = 1;
    // точки равноденствий и солнцестояний
    [79, 172, 265, 355].forEach(d => {
      const a = earthAng(d);
      c.fillStyle = '#e9eef8';
      c.beginPath(); c.arc(cx + R * Math.cos(a), cy - R * Math.sin(a), 1.6, 0, Math.PI * 2); c.fill();
    });
    // Солнце
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, S * 0.13);
    g.addColorStop(0, 'rgba(255,246,220,1)'); g.addColorStop(0.3, 'rgba(255,200,110,.9)'); g.addColorStop(1, 'rgba(255,150,50,0)');
    c.fillStyle = g; c.beginPath(); c.arc(cx, cy, S * 0.13, 0, Math.PI * 2); c.fill();
    // Земля: освещённая половина смотрит на Солнце
    const a = earthAng(doy), ex = cx + R * Math.cos(a), ey = cy - R * Math.sin(a), er = Math.max(4, S * 0.045);
    const toSun = Math.atan2(cy - ey, cx - ex);
    c.fillStyle = '#0e1a36'; c.beginPath(); c.arc(ex, ey, er, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#6fa8ec'; c.beginPath(); c.arc(ex, ey, er, toSun - Math.PI / 2, toSun + Math.PI / 2); c.closePath(); c.fill();
    c.strokeStyle = 'rgba(230,240,255,.9)'; c.lineWidth = 1; c.beginPath(); c.arc(ex, ey, er + 2.5, 0, Math.PI * 2); c.stroke();
    // наклон оси: северный полюс всегда смотрит в одну сторону (к Солнцу — в июне)
    c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(ex, ey + er + 3); c.lineTo(ex, ey - er - 5); c.stroke();
    c.fillStyle = '#ff8a7a'; c.beginPath(); c.arc(ex, ey - er - 5, 1.8, 0, Math.PI * 2); c.fill();
    // направление движения: стрелка чуть впереди Земли
    const fa = a + 0.32, fx = cx + R * Math.cos(fa), fy = cy - R * Math.sin(fa);
    const dir = Math.atan2(-(Math.cos(fa)), -Math.sin(fa));
    c.save(); c.translate(fx, fy); c.rotate(dir);
    c.fillStyle = 'rgba(233,238,248,.8)'; c.beginPath(); c.moveTo(4, 0); c.lineTo(-3, -3); c.lineTo(-3, 3); c.closePath(); c.fill();
    c.restore();
  }
  function showOrbit() {
    drawOrbit();
    orbitC.classList.add('show');
    clearTimeout(orbitTimer);
    orbitTimer = setTimeout(() => { if (!doyHeld) orbitC.classList.remove('show'); }, 1800);
  }
  doyIn.addEventListener('pointerdown', () => { doyHeld = true; showOrbit(); });
  addEventListener('pointerup', () => { if (doyHeld) { doyHeld = false; showOrbit(); } });
  doyIn.addEventListener('input', () => {
    doy = +doyIn.value;
    showOrbit();
    setSim();
    syncDoy();
    updDaylen();
  });
  // смена года: месяц и число остаются, меняется только год (и фаза Луны)
  function setYear(y) {
    const d = new Date(YEAR0 + doy * DAY);
    simYear = y; YEAR0 = Date.UTC(y, 0, 1);
    doy = Math.max(0, Math.min(364, Math.round((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - YEAR0) / DAY)));
    doyIn.value = doy;
    setSim(); syncDoy(); updDaylen();
  }
  // выставить дату и местное время по моменту UTC (мс) в поясе наблюдателя
  function setFromUtc(ms) {
    lastZone = zoneH();
    const loc = ms + lastZone * 3.6e6, d = new Date(loc), y = d.getUTCFullYear();
    if (y >= 1900 && y <= 2100 && y !== simYear) { simYear = y; YEAR0 = Date.UTC(y, 0, 1); yearMenu.refresh(); }
    doy = Math.max(0, Math.min(364, Math.round((Date.UTC(simYear, d.getUTCMonth(), d.getUTCDate()) - YEAR0) / DAY)));
    todLoc = mod(loc, DAY);
    doyIn.value = doy; setSim(); syncDoy(); updDaylen(); yearMenu.refresh();
  }
  // сдвиг местной даты на n суток (переход через местную полночь), в том числе через границу года
  function shiftDay(n) {
    const d = new Date(YEAR0 + (doy + n) * DAY), y = d.getUTCFullYear();
    if (y < 1900 || y > 2100) return;
    if (y !== simYear) { simYear = y; YEAR0 = Date.UTC(y, 0, 1); yearMenu.refresh(); }
    doy = Math.max(0, Math.min(364, Math.round((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - YEAR0) / DAY)));
    doyIn.value = doy; syncDoy(); updDaylen();
  }
  function placeMonths() {
    const w = doyIn.clientWidth, thumb = 16;
    if (!w) return;
    monthsEl.innerHTML = '';
    t('months').split('').forEach((m, i) => {
      const mid = (Date.UTC(2025, i, 15) - Date.UTC(2025, 0, 1)) / 864e5 / 364;
      const s = document.createElement('span');
      s.textContent = m;
      s.style.left = (thumb / 2 + mid * (w - thumb)) + 'px';
      monthsEl.appendChild(s);
    });
  }
  if (window.ResizeObserver) new ResizeObserver(placeMonths).observe(doyIn);
  $('pause').addEventListener('click', e => {
    paused = !paused;
    $('pauseText').textContent = t(paused ? 'inPause' : 'playing');
    e.currentTarget.classList.toggle('paused', paused);
  });

  function fmtCoord(o) {
    const la = num(Math.abs(o.lat).toFixed(1)) + '° ' + t('lat')[o.lat >= 0 ? 0 : 1];
    const lo = num(Math.abs(o.lon).toFixed(1)) + '° ' + t('lon')[o.lon >= 0 ? 0 : 1];
    return la + '  ' + lo;
  }

  // обзор неба мышью
  let drag = null;
  // по небу тянем 1:1 с углом экрана, по ленте компаса — в несколько раз быстрее и только по горизонту
  const COMPASS_GAIN = 4;
  function bindDrag(el, gain, horizontalOnly) {
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const tracking = follow.checked || focusMoon || trackPlane;
      drag = { x: e.clientX, y: e.clientY, yaw, pitch, tracking, oy: trackOff.yaw, op: trackOff.pitch };
      if (!tracking) focusing = false;                  // обычный облёт отменяет только перелёт к звезде
      el.setPointerCapture(e.pointerId); el.classList.add('drag');
    });
    el.addEventListener('pointermove', e => {
      if (!drag) return;
      const k = camera.fov * DEG / canvas.clientHeight * gain;
      if (drag.tracking) {                              // наведены на цель: двигаем смещение, а не саму камеру
        trackOff.yaw = Math.max(-OFF_YAW, Math.min(OFF_YAW, drag.oy + (e.clientX - drag.x) * k));
        if (!horizontalOnly) trackOff.pitch = Math.max(-OFF_PITCH, Math.min(OFF_PITCH, drag.op + (e.clientY - drag.y) * k));
        return;
      }
      yaw = drag.yaw + (e.clientX - drag.x) * k;
      if (!horizontalOnly) pitch = Math.max(-1.4, Math.min(1.5, drag.pitch + (e.clientY - drag.y) * k));
    });
    const end = () => { drag = null; el.classList.remove('drag'); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
  bindDrag(canvas, 1, false);
  bindDrag($('compass'), COMPASS_GAIN, true);
  // зум к курсору: точка неба под курсором остаётся под ним (поворачиваем камеру на разницу)
  const zD = new THREE.Vector3(), zC = new THREE.Vector3(), zV = new THREE.Vector3();
  function zoomAt(newZoom, cx, cy) {
    const nx = cx / innerWidth * 2 - 1, ny = 1 - cy / innerHeight * 2;
    const ndc = camera.fov * DEG;
    zD.set(nx * Math.tan(ndc / 2) * camera.aspect, ny * Math.tan(ndc / 2), -1).applyQuaternion(camera.quaternion).normalize();
    zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, newZoom));
    applyZoom();
    const ty = Math.tan(camera.fov * DEG / 2);
    zC.set(nx * ty * camera.aspect, ny * ty, -1).normalize();
    if (follow.checked || focusMoon || trackPlane) { updDaylen(); return; }   // при слежении цель держится по центру: зум без сдвига, иначе камера раскачивается
    // Ry(yaw)·Rx(pitch)·c = d: высота d не зависит от yaw → находим pitch, потом yaw
    const R = Math.hypot(zC.y, zC.z), phi = Math.atan2(zC.z, zC.y), a = Math.acos(Math.max(-1, Math.min(1, zD.y / R)));
    const cands = [a - phi, -a - phi].map(p => Math.atan2(Math.sin(p), Math.cos(p)));
    let p = Math.abs(cands[0] - pitch) <= Math.abs(cands[1] - pitch) ? cands[0] : cands[1];
    p = Math.max(-1.4, Math.min(1.5, p));
    zV.copy(zC).applyAxisAngle(new THREE.Vector3(1, 0, 0), p);
    yaw = Math.atan2(zD.x, zD.z) - Math.atan2(zV.x, zV.z); pitch = p; focusing = false;
    camera.rotation.y = yaw; camera.rotation.x = pitch; camera.updateMatrixWorld();
    updDaylen();
  }
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    zoomAt(zoom * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  }, { passive: false });

  // стороны света
  const cards = [[0, 0, 0, 1], [1, -1, 0, 0], [2, 0, 0, -1], [3, 1, 0, 0]].map(([i, x, y, z]) => {
    const el = document.createElement('div');
    el.className = 'cardinal'; el.textContent = t('cardinals')[i];
    document.body.appendChild(el);
    return { el, v: new THREE.Vector3(x, 0.012, z).multiplyScalar(500) };
  });
  const tmp = new THREE.Vector3();

  // «солнце всегда»
  // флажки, запоминаются в браузере
  function loadFlag(k, def) { try { const v = localStorage.getItem('sky.' + k); return v === null ? def : v === '1'; } catch (e) { return def; } }
  function saveFlag(k, v) { try { localStorage.setItem('sky.' + k, v ? '1' : '0'); } catch (e) {} }
  const always = $('always'), compassOn = $('compassOn');
  // «Следовать за Солнцем» — кнопка; объект с полем checked нужен остальному коду, как у галочки раньше
  const followBtn = $('followBtn'), followOff = $('followOff');
  const updateFree = () => followOff.setAttribute('aria-pressed', String(!follow.v && !focusMoon && !trackPlane));   // «Свободно» горит, когда не следим ни за чем
  const follow = { v: false, get checked() { return this.v; }, set checked(x) { this.v = !!x; followBtn.setAttribute('aria-pressed', String(this.v)); updateFree(); } };
  always.checked = loadFlag('always', false);
  follow.checked = loadFlag('follow', false);
  compassOn.checked = loadFlag('compass', true);
  starLabelsOn.checked = loadFlag('starLabels', true);
  starLabelsOn.addEventListener('change', () => saveFlag('starLabels', starLabelsOn.checked));
  const shadeOn = $('shadeOn');
  shadeOn.checked = loadFlag('sunShade', true);
  shadeOn.addEventListener('change', () => saveFlag('sunShade', shadeOn.checked));
  const moonOn = $('moonOn'), moonFocusBtn = $('moonFocus');
  moonOn.checked = loadFlag('moon', true);
  moonFocusBtn.disabled = !moonOn.checked;
  moonOn.addEventListener('change', () => { saveFlag('moon', moonOn.checked); moonFocusBtn.disabled = !moonOn.checked; if (!moonOn.checked) setMoonFocus(false); });
  // «Следовать»: камера сама поворачивается к Луне и сопровождает её (зум не трогаем), пока не потянешь небо или не нажмёшь снова
  function setMoonFocus(on) {
    focusMoon = on;
    if (on) { trackPlane = false; trackOff.yaw = trackOff.pitch = 0; }
    moonFocusBtn.setAttribute('aria-pressed', String(on)); updateFree();
    if (on) { focusing = false; markStar = -1; if (follow.checked) { follow.checked = false; saveFlag('follow', false); } }
  }
  moonFocusBtn.addEventListener('click', () => setMoonFocus(!focusMoon));
  followOff.addEventListener('click', () => { follow.checked = false; saveFlag('follow', false); setMoonFocus(false); setPlaneTrack(false); });
  const smooth = $('smooth');
  smooth.checked = loadFlag('smooth', true);
  smooth.addEventListener('change', () => saveFlag('smooth', smooth.checked));
  always.addEventListener('change', () => saveFlag('always', always.checked));
  // слежение за Солнцем, Луной и самолётом исключают друг друга
  function setSunFollow(on) { follow.checked = on; saveFlag('follow', on); if (on) { setMoonFocus(false); setPlaneTrack(false); trackOff.yaw = trackOff.pitch = 0; } }
  followBtn.addEventListener('click', () => setSunFollow(!follow.checked));
  compassOn.addEventListener('change', () => { saveFlag('compass', compassOn.checked); applyCompass(); });

  // ---------- компас (пеленг по горизонтали взгляда) ----------
  const compass = $('compass'), cctx = compass.getContext('2d');
  function applyCompass() {
    compass.hidden = !compassOn.checked;
    document.body.classList.toggle('compass-on', compassOn.checked);
    resize();
  }
  function drawCompass(camAzDeg, sunAzDeg, sunAltDeg) {
    if (compass.hidden) return;
    const NAMES = t('names'), INTER = t('inter'), RUMB = t('rumb');
    const dpr = Math.min(devicePixelRatio, 2);
    const W = compass.clientWidth, Ht = compass.clientHeight;
    if (compass.width !== Math.round(W * dpr) || compass.height !== Math.round(Ht * dpr)) {
      compass.width = Math.round(W * dpr); compass.height = Math.round(Ht * dpr);
    }
    const c = cctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, Ht);
    const off = Ht - 46;               // отступ под вырез телефона
    const cx = W / 2;
    const tanHalf = Math.tan(camera.fov * DEG / 2) * camera.aspect;
    const xOf = d => cx + Math.tan(d * DEG) / tanHalf * cx;   // d — отклонение от направления взгляда
    const ppd = cx / tanHalf * DEG;                           // пикселей на градус в центре
    const step = [0.5, 1, 2, 5, 10, 15, 30, 45, 90].find(s => s * ppd >= 62) || 90;
    const minor = step >= 10 ? 5 : step / 2;
    const halfView = Math.min(85, Math.atan(tanHalf) / DEG);
    const isMul = (a, m) => Math.abs(a / m - Math.round(a / m)) < 1e-6;
    const mod = (v, m) => ((v % m) + m) % m;
    const rel = a => mod(a - camAzDeg + 180, 360) - 180;   // всегда в [-180, 180)

    c.textAlign = 'center'; c.textBaseline = 'middle';
    // засечки
    for (let a = Math.ceil((camAzDeg - halfView) / minor) * minor; a <= camAzDeg + halfView; a += minor) {
      const d = a - camAzDeg;
      const x = xOf(d);
      const major = isMul(a, step);
      c.strokeStyle = major ? 'rgba(230,238,250,.75)' : 'rgba(200,215,240,.32)';
      c.lineWidth = major ? 1.5 : 1;
      c.beginPath(); c.moveTo(x, off + 46); c.lineTo(x, off + (major ? 34 : 39)); c.stroke();
    }
    // текущий пеленг считаем заранее: под его плашкой подписи не рисуем
    const brgF = mod(camAzDeg, 360);
    const brg = step < 5 ? num((Math.round(brgF * 10) / 10 % 360).toFixed(1)) : String(Math.round(brgF) % 360);
    const txt = brg + '° ' + RUMB[Math.round(brgF / 45) % 8];
    c.font = '600 13px "JetBrains Mono", ui-monospace, monospace';
    const bw = c.measureText(txt).width + 18;
    // стороны света — сначала, чтобы числа рядом с ними не налезали
    const taken = [[cx - bw / 2 - 6, cx + bw / 2 + 6]];
    c.font = '800 13px Manrope, system-ui, sans-serif';
    for (const k in NAMES) {
      const d = rel(+k); if (Math.abs(d) > halfView) continue;
      const x = xOf(d), w = c.measureText(NAMES[k]).width;
      if (taken.some(([l, r]) => x + w / 2 > l && x - w / 2 < r)) continue;   // не прятать наполовину под плашкой
      c.fillStyle = +k === 0 ? '#ff8a7a' : '#f2f6fc';
      c.fillText(NAMES[k], x, off + 19);
      taken.push([x - w / 2 - 8, x + w / 2 + 8]);
    }
    c.font = '700 12px Manrope, system-ui, sans-serif';
    for (const k in INTER) {
      const d = rel(+k); if (Math.abs(d) > halfView) continue;
      const x = xOf(d), w = c.measureText(INTER[k]).width;
      if (taken.some(([l, r]) => x + w / 2 > l && x - w / 2 < r)) continue;
      c.fillStyle = 'rgba(242,246,252,.85)';
      c.fillText(INTER[k], x, off + 19);
      taken.push([x - w / 2 - 8, x + w / 2 + 8]);
    }
    c.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
    for (let a = Math.ceil((camAzDeg - halfView) / step) * step; a <= camAzDeg + halfView; a += step) {
      const an = Math.round(mod(a, 360) * 10) / 10 % 360;
      if (NAMES[an] || INTER[an]) continue;
      const x = xOf(a - camAzDeg);
      const label = num(an);
      const w = c.measureText(label).width;
      if (taken.some(([l, r]) => x + w / 2 > l && x - w / 2 < r)) continue;
      c.fillStyle = 'rgba(170,186,210,.9)';
      c.fillText(label, x, off + 19);
    }
    // солнце на ленте
    const ds = rel(sunAzDeg);
    if (Math.abs(ds) <= halfView) {
      const x = xOf(ds), up = sunAltDeg > 0;
      c.beginPath(); c.arc(x, off + 37, 4.5, 0, Math.PI * 2);
      c.fillStyle = up ? '#ffc46b' : 'rgba(217,195,156,.45)'; c.fill();
      if (up) { c.strokeStyle = 'rgba(255,196,107,.35)'; c.lineWidth = 4; c.stroke(); }
    }
    // центральная метка и текущий пеленг
    c.font = '600 13px "JetBrains Mono", ui-monospace, monospace';
    c.fillStyle = 'rgba(8,13,26,.96)';
    c.strokeStyle = 'rgba(255,196,107,.8)'; c.lineWidth = 1;
    const bx = cx - bw / 2, by = off + 7, bh = 24, r = 6;
    c.beginPath();
    c.moveTo(bx + r, by); c.arcTo(bx + bw, by, bx + bw, by + bh, r); c.arcTo(bx + bw, by + bh, bx, by + bh, r);
    c.arcTo(bx, by + bh, bx, by, r); c.arcTo(bx, by, bx + bw, by, r); c.closePath();
    c.fill(); c.stroke();
    c.fillStyle = '#ffc46b'; c.fillText(txt, cx, by + bh / 2 + 0.5);
    c.beginPath(); c.moveTo(cx, off + 33); c.lineTo(cx - 5, off + 46); c.lineTo(cx + 5, off + 46); c.closePath(); c.fill();
  }
  const ptr = document.createElement('div');
  ptr.className = 'sunptr';
  ptr.innerHTML = '<i></i><span></span>';
  ptr.hidden = true;
  document.body.appendChild(ptr);
  const ptrArrow = ptr.firstChild, ptrText = ptr.lastChild;
  const camDir = new THREE.Vector3();

  function updatePointer(sunDir, altDeg) {
    if (!always.checked) { ptr.hidden = true; return; }
    camDir.copy(sunDir).transformDirection(camera.matrixWorldInverse);
    tmp.copy(sunDir).multiplyScalar(500).project(camera);
    const inView = camDir.z < 0 && Math.abs(tmp.x) <= 0.97 && Math.abs(tmp.y) <= 0.97;
    if (inView) { ptr.hidden = true; return; }
    ptr.hidden = false;
    let dx = camDir.x, dy = camDir.y;
    if (camDir.z < 0 && Math.abs(tmp.x) < 50) { dx = tmp.x; dy = tmp.y; }
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const W = innerWidth, H = innerHeight;
    const cx = W / 2, cy = H / 2;
    const top = 24, bottom = H - 120;
    const hx = Math.max(10, cx - 40);
    const hy = Math.max(10, Math.min(cy - top, bottom - cy));
    const k = Math.min(Math.abs(dx) > 1e-6 ? hx / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? hy / Math.abs(dy) : Infinity);
    let x = cx + dx * k, y = cy - dy * k;
    // не залезать под панели: сдвигаем стрелку под панель, над которой она оказалась
    for (const r of panelRects) {
      if (x > r.left - 8 && x < r.right + 8 && y > r.top - 8 && y < r.bottom + 8) y = Math.min(bottom, r.bottom + 16);
    }
    ptrArrow.style.transform = `rotate(${Math.atan2(-dy, dx)}rad)`;
    ptrText.textContent = t('sunPtr') + ' ' + (altDeg >= 0 ? '+' : '−') + Math.abs(altDeg).toFixed(0) + '°';
    ptr.style.flexDirection = dx < 0 ? 'row' : 'row-reverse';
    const bw = ptr.offsetWidth, bh = ptr.offsetHeight;
    ptr.style.transform = `translate(${x - (dx < 0 ? 6 : bw - 6)}px, ${y - bh / 2}px)`;
  }

  // ================== МИНИ-МОДЕЛЬ: ЗЕМЛЯ И СОЛНЦЕ С ОРБИТЫ ==================
  // Инерциальная рамка: +Y — ось Земли (север). Солнце неподвижно на склонении dec,
  // Земля вращается вокруг Y на гринвичский часовой угол солнца. Орбитального движения нет.
  const gCanvas = $('globe');
  const gRenderer = new THREE.WebGLRenderer({ canvas: gCanvas, antialias: true, alpha: true });
  gRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  gRenderer.setClearColor(0x000000, 0);
  const gScene = new THREE.Scene();
  const gCam = new THREE.PerspectiveCamera(40, 4 / 3, 0.1, 600);
  const gTarget = new THREE.Vector3(0, 0, 0);
  let orb = { theta: 60 * DEG, phi: 0.35, r: 4.3 };

  // текстура Земли из маски суши
  function makeEarthTexture() {
    const W = 512, H = 256;
    const bin = atob(LAND_B64);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const cx = c.getContext('2d');
    const img = cx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      const lat = 90 - (y + 0.5) / H * 180, al = Math.abs(lat);
      const desert = Math.exp(-Math.pow((al - 24) / 8, 2)) * 0.85;
      const ice = lat < -62 || al > 72 ? 1 : 0;
      const tundra = Math.min(1, Math.max(0, (al - 55) / 15));
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const land = (bin.charCodeAt(i >> 3) >> (i & 7)) & 1;
        const n = (Math.sin(x * 0.37 + y * 0.21) + Math.sin(x * 0.11 - y * 0.29)) * 0.04;
        let r, g, b;
        if (land) {
          r = 0.22 + desert * 0.52 + tundra * 0.2; g = 0.40 + desert * 0.18 + tundra * 0.08; b = 0.18 + desert * 0.16 + tundra * 0.12;
          if (ice) { r = 0.88; g = 0.92; b = 0.95; }
          r += n; g += n; b += n;
        } else {
          const pole = Math.min(1, Math.max(0, (al - 50) / 30));
          r = 0.04 + pole * 0.04; g = 0.14 + pole * 0.06; b = 0.33 + pole * 0.05;
        }
        const o = i * 4;
        img.data[o] = Math.min(255, r * 255); img.data[o + 1] = Math.min(255, g * 255); img.data[o + 2] = Math.min(255, b * 255); img.data[o + 3] = 255;
      }
    }
    cx.putImageData(img, 0, 0);
    // мягкие сетки: экватор и тропики
    cx.globalAlpha = 0.18; cx.strokeStyle = '#ffffff'; cx.lineWidth = 1;
    [0, 23.44, -23.44].forEach(lat => { const y = (90 - lat) / 180 * H; cx.setLineDash(lat ? [3, 4] : []); cx.beginPath(); cx.moveTo(0, y); cx.lineTo(W, y); cx.stroke(); });
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    return tex;
  }

  const earthMat = new THREE.ShaderMaterial({
    uniforms: { uTex: { value: makeEarthTexture() }, uSun: { value: new THREE.Vector3(1, 0, 0) } },
    vertexShader: `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal);
        vV = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D uTex; uniform vec3 uSun;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        vec3 n = normalize(vN);
        vec3 tex = texture2D(uTex, vUv).rgb;
        float l = dot(n, uSun);
        float day = smoothstep(-0.06, 0.10, l);
        vec3 dayC = tex * (0.35 + 0.85 * max(l, 0.0));
        vec3 nightC = tex * 0.09 + vec3(0.008, 0.012, 0.035);
        vec3 col = mix(nightC, dayC, day);
        col += vec3(0.55, 0.22, 0.06) * exp(-pow(l / 0.07, 2.0)) * 0.35;
        float rim = pow(1.0 - max(dot(n, normalize(vV)), 0.0), 3.0);
        col += vec3(0.35, 0.6, 1.0) * rim * (0.08 + 0.9 * smoothstep(-0.25, 0.4, l));
        gl_FragColor = vec4(col, 1.0);
      }`
  });
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), earthMat);
  gScene.add(earth);

  // ось Земли
  const axisGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -1.3, 0), new THREE.Vector3(0, 1.3, 0)]);
  gScene.add(new THREE.Line(axisGeo, new THREE.LineBasicMaterial({ color: 0x8fa6c8, transparent: true, opacity: 0.35 })));

  // наблюдатель: точка + «столбик» к зениту, прикреплены к вращающейся Земле
  const obsGroup = new THREE.Group();
  const obsDot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffc46b }));
  const obsStick = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.28, 0)]),
    new THREE.LineBasicMaterial({ color: 0xffc46b })
  );
  const obsRing = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.075, 32), new THREE.MeshBasicMaterial({ color: 0xffc46b, side: THREE.DoubleSide, transparent: true, opacity: 0.7 }));
  obsRing.rotation.x = -Math.PI / 2;
  obsGroup.add(obsDot, obsStick, obsRing);
  earth.add(obsGroup);

  function llToVec(latDeg, lonDeg, r = 1) {
    const la = latDeg * DEG, lo = lonDeg * DEG;
    return new THREE.Vector3(Math.cos(la) * Math.cos(lo) * r, Math.sin(la) * r, -Math.cos(la) * Math.sin(lo) * r);
  }
  const yUp = new THREE.Vector3(0, 1, 0);
  let observerSite = -1, obsMenu = null;   // индекс выбранной обсерватории или −1, если точка выбрана кликом по Земле
  function placeObserver() {
    const n = llToVec(observer.lat, observer.lon);
    obsGroup.position.copy(n).multiplyScalar(1.003);
    obsGroup.quaternion.setFromUnitVectors(yUp, n);
    $('obsCoord').textContent = fmtCoord(observer);
    const o = OBSERVATORIES[observerSite], li = I18N.lang === 'ru' ? 1 : 0;
    $('obsName').textContent = o ? o.name[li] + ' · ' + o.city[li] : '';
    if (obsMenu) obsMenu.select(observerSite);
  }
  placeObserver();
  initSettingsPopover();
  initChangelog();
  initTips();
  const yearMenu = initYearMenu({ get: () => simYear, set: setYear });
  // «Сейчас»: настоящие год, дата и время суток (скорость и пауза остаются как были)
  $('nowBtn').addEventListener('click', () => {
    setFromUtc(Date.now());
  });
  obsMenu = initObservatoryMenu({
    coords: () => observer,
    pick(i) { observerSite = i; observer.lat = OBSERVATORIES[i].lat; observer.lon = OBSERVATORIES[i].lon; placeObserver(); },
  });
  obsMenu.select(observerSite);

  // ---------- состояние в адресной строке: место, взгляд, зум, дата и время (#lat=…&lon=…&yaw=…&pitch=…&z=…&t=…) ----------
  // Восстанавливаем при загрузке и обновляем несколько раз в секунду (replaceState: история браузера не засоряется).
  (function restoreHash() {
    const q = new URLSearchParams(location.hash.slice(1)), num = k => (q.has(k) && isFinite(+q.get(k))) ? +q.get(k) : null;
    const lat = num('lat'), lon = num('lon'), site = num('site'), yw = num('yaw'), pt = num('pitch'), z = num('z'), t = num('t');
    if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      observer.lat = lat; observer.lon = lon;
      observerSite = site !== null && OBSERVATORIES[site] && OBSERVATORIES[site].lat === lat && OBSERVATORIES[site].lon === lon ? site : -1;
      placeObserver();
    }
    if (yw !== null) yaw = yw * DEG;
    if (pt !== null) pitch = Math.max(-1.4, Math.min(1.5, pt * DEG));
    if (z !== null) { zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)); applyZoom(); }
    if (t !== null) setFromUtc(t);
  })();
  let hashTick = 0, lastHash = '';
  function saveHash(now) {
    if (now - hashTick < 400) return;
    hashTick = now;
    const r = (v, d) => +v.toFixed(d);
    const h = '#lat=' + r(observer.lat, 4) + '&lon=' + r(observer.lon, 4) + (observerSite >= 0 ? '&site=' + observerSite : '') +
      '&yaw=' + r(yaw / DEG, 1) + '&pitch=' + r(pitch / DEG, 1) + '&z=' + r(zoom, 2) + '&t=' + Math.round(simTime);
    if (h === lastHash) return;
    lastHash = h;
    try { history.replaceState(null, '', h); } catch (e) {}
  }


  // ---------- «Прятать управление»: после 5 секунд без мыши в их области левая колонка и правая панель уезжают за край ----------
  // Область запоминаем, пока панель на месте; когда мышь входит в неё снова, панель плавно возвращается.
  (function initAutoHide() {
    const box = $('hideUi'); box.checked = loadFlag('hideUi', false);
    const IDLE = 5000, PAD = 10;
    const zones = [
      { el: document.querySelector('.hud-col'), rect: null, last: performance.now(), away: false },
      { el: $('globePanel'), rect: null, last: performance.now(), away: false },
    ];
    let mx = -1, my = -1;
    const inside = (z, x, y) => z.rect && x >= z.rect.left - PAD && x <= z.rect.right + PAD && y >= z.rect.top - PAD && y <= z.rect.bottom + PAD;
    const remember = z => { if (!z.away) { const r = z.el.getBoundingClientRect(); z.rect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; } };
    const setAway = (z, away) => { if (z.away === away) return; z.away = away; z.el.classList.toggle('is-away', away); };
    const showAll = () => zones.forEach(z => { setAway(z, false); z.last = performance.now(); remember(z); });
    const busy = z => z.el.contains(document.activeElement) && document.activeElement !== document.body ||
      (z.el.id === 'globePanel' && (!$('settingsPop').hidden || !!document.querySelector('.obs-menu:not([hidden]), .lang-menu:not([hidden]), .year-menu:not([hidden])')));
    addEventListener('pointermove', e => {
      mx = e.clientX; my = e.clientY;
      if (!box.checked) return;
      for (const z of zones) if (inside(z, mx, my)) { z.last = performance.now(); if (z.away) setAway(z, false); }
    }, true);
    addEventListener('pointerdown', e => { if (box.checked) for (const z of zones) if (z.el.contains(e.target)) z.last = performance.now(); }, true);
    addEventListener('keydown', () => { if (box.checked) for (const z of zones) if (busy(z)) z.last = performance.now(); }, true);
    addEventListener('resize', () => { if (box.checked) showAll(); });
    setInterval(() => {
      if (!box.checked) return;
      const now = performance.now();
      for (const z of zones) {
        if (z.away) continue;
        remember(z);
        if (inside(z, mx, my) || busy(z)) { z.last = now; continue; }
        if (now - z.last > IDLE) setAway(z, true);
      }
    }, 250);
    box.addEventListener('change', () => { saveFlag('hideUi', box.checked); showAll(); });
    showAll();
  })();

  // солнце мини-модели
  function glowTexture(stops) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    stops.forEach(([o, col]) => g.addColorStop(o, col));
    x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }
  const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture([[0, 'rgba(255,240,200,1)'], [0.18, 'rgba(255,214,130,0.95)'], [0.35, 'rgba(255,170,70,0.35)'], [1, 'rgba(255,140,40,0)']]),
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true
  }));
  // солнце далеко: лучи у Земли практически параллельны, на экране — маленький диск
  const SUN_DIST = 120;
  sunGlow.scale.set(5, 5, 1);
  gScene.add(sunGlow);

  // фон мини-карты: те же настоящие звёзды и Млечный Путь, что на небе наблюдателя. Группа в системе «Солнце неподвижно»:
  // звёздная рамка (прямое восхождение от точки весны) поворачивается так, чтобы Солнце стояло на своём настоящем прямом
  // восхождении, поэтому с датой фон медленно сдвигается. −π/2 переводит ось рамки неба в ось мини-модели.
  const gStars = new THREE.Group();
  gStars.scale.setScalar(0.28);
  {
    const gStarMat = starMat.clone();
    gStarMat.uniforms.uNight = { value: 0.9 }; gStarMat.uniforms.uHorizon.value = 0; gStarMat.uniforms.uScale.value = 0.75;
    gStarMat.uniforms.uPR.value = gRenderer.getPixelRatio();
    const pts = new THREE.Points(starGeo, gStarMat); pts.frustumCulled = false;
    const gMwMat = mwMat.clone();
    gMwMat.uniforms.uMW.value = mwTex; gMwMat.uniforms.uNight = { value: 1 }; gMwMat.uniforms.uHorizon.value = 0; gMwMat.uniforms.uGain.value = 0.5;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(950, 48, 24), gMwMat); dome.frustumCulled = false;
    gStars.add(pts, dome);
    gScene.add(gStars);
  }

  // Луна на мини-карте в масштабе 1:1: радиус 0,273 радиуса Земли, расстояние ≈ 60 радиусов Земли (как есть).
  // Чтобы увидеть её, колесом отдаляем камеру; у края кадра подпись-стрелка. Кольцо — орбита в её настоящей плоскости
  // (наклон 5,1° к эклиптике, узел движется)
  const EARTH_R_KM = 6371;
  // «Фонарик» поля зрения: пирамида света от наблюдателя, повторяющая камеру (направление, ширину и высоту обзора).
  // Живёт в системе вращающейся Земли в точке наблюдателя: оси (восток, вверх, север), углы пирамиды берём прямо из базиса камеры.
  const fovOn = $('fovOn');
  fovOn.checked = loadFlag('fovCone', false);
  fovOn.addEventListener('change', () => saveFlag('fovCone', fovOn.checked));
  const fovGroup = new THREE.Group(); fovGroup.matrixAutoUpdate = false; fovGroup.visible = false; fovGroup.frustumCulled = false;
  earth.add(fovGroup);
  const FOV_L = SUN_DIST;                         // пирамида достаёт до Солнца мини-модели (и проходит мимо Луны, если смотреть на неё)
  const fovPos = new THREE.BufferAttribute(new Float32Array(5 * 3), 3), fovGeo = new THREE.BufferGeometry();
  fovPos.setUsage(THREE.DynamicDrawUsage);
  fovGeo.setAttribute('position', fovPos);
  fovGeo.setAttribute('aT', new THREE.BufferAttribute(new Float32Array([0, 1, 1, 1, 1]), 1));
  fovGeo.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1]);
  const fovBeam = new THREE.Mesh(fovGeo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: 'attribute float aT; varying float vT; void main(){ vT = aT; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying float vT; void main(){ float a = 0.26 * pow(1.0 - vT, 0.6); gl_FragColor = vec4(1.0, 0.82, 0.48, a); }',
  }));
  fovBeam.frustumCulled = false;
  const fovEdgeGeo = new THREE.BufferGeometry();
  fovEdgeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 3), 3));
  fovEdgeGeo.getAttribute('position').setUsage(THREE.DynamicDrawUsage);
  const fovEdges = new THREE.LineSegments(fovEdgeGeo, new THREE.LineBasicMaterial({ color: 0xffd98f, transparent: true, opacity: 0.6, depthWrite: false }));
  fovEdges.frustumCulled = false;
  fovGroup.add(fovBeam, fovEdges);
  const fUp = new THREE.Vector3(), fEast = new THREE.Vector3(), fNorth = new THREE.Vector3(), fFwd = new THREE.Vector3(), fRight = new THREE.Vector3(), fCamUp = new THREE.Vector3(), fC = new THREE.Vector3();
  const fovCorner = (sx, sy, tx, ty, out) => {       // угол пирамиды в системе (восток, вверх, север): мир неба → восток = −X, север = +Z
    fC.copy(fFwd).addScaledVector(fRight, sx * tx).addScaledVector(fCamUp, sy * ty).multiplyScalar(FOV_L);
    out.set(-fC.x, fC.y, fC.z);
  };
  const fc = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  function updateFov() {
    fovGroup.visible = fovOn.checked;
    if (!fovOn.checked) return;
    const la = observer.lat * DEG, lo = observer.lon * DEG;
    fUp.set(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
    fEast.set(-Math.sin(lo), 0, -Math.cos(lo));
    fNorth.crossVectors(fUp, fEast);
    fovGroup.matrix.makeBasis(fEast, fUp, fNorth).setPosition(fUp.x * 1.004, fUp.y * 1.004, fUp.z * 1.004);
    fovGroup.matrixWorldNeedsUpdate = true;
    camera.getWorldDirection(fFwd);
    fRight.setFromMatrixColumn(camera.matrixWorld, 0); fCamUp.setFromMatrixColumn(camera.matrixWorld, 1);
    const ty = Math.tan(camera.fov * DEG / 2), tx = ty * camera.aspect;
    fovCorner(-1, 1, tx, ty, fc[0]); fovCorner(1, 1, tx, ty, fc[1]); fovCorner(1, -1, tx, ty, fc[2]); fovCorner(-1, -1, tx, ty, fc[3]);
    const p = fovPos.array;
    p.fill(0, 0, 3);
    for (let i = 0; i < 4; i++) { p[3 + i * 3] = fc[i].x; p[4 + i * 3] = fc[i].y; p[5 + i * 3] = fc[i].z; }
    fovPos.needsUpdate = true;
    const e = fovEdgeGeo.getAttribute('position').array;
    let k = 0;
    const put = v => { e[k++] = v.x; e[k++] = v.y; e[k++] = v.z; };
    for (let i = 0; i < 4; i++) { e[k++] = 0; e[k++] = 0; e[k++] = 0; put(fc[i]); }                         // четыре ребра от наблюдателя
    for (let i = 0; i < 4; i++) { put(fc[i]); put(fc[(i + 1) % 4]); }                                      // рамка на дальнем конце
    fovEdgeGeo.getAttribute('position').needsUpdate = true;
  }
  const gMoonRoot = new THREE.Group();
  const gMoonMat = MoonKit.material(moonTex);
  gMoonMat.uniforms.uGain.value = 1.0;
  const gMoon = new THREE.Mesh(moonGeo, gMoonMat);
  gMoon.scale.setScalar(0.2727); gMoon.frustumCulled = false;
  const gOrbitPts = []; for (let i = 0; i < 240; i++) { const a = i / 240 * Math.PI * 2; gOrbitPts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0)); }
  const gOrbit = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(gOrbitPts), new THREE.LineBasicMaterial({ color: 0x9fb4d8, transparent: true, opacity: 0.28 }));
  gOrbit.matrixAutoUpdate = false; gOrbit.frustumCulled = false;
  gMoonRoot.add(gMoon, gOrbit);
  gScene.add(gMoonRoot);

  const sunW = new THREE.Vector3();
  function updateGlobe(sol) {
    sunW.set(Math.cos(sol.dec), Math.sin(sol.dec), 0);
    earthMat.uniforms.uSun.value.copy(sunW);
    earth.rotation.y = sol.Hg;
    gStars.rotation.y = -Math.PI / 2 - sol.raSun;
    gMoonRoot.rotation.y = gStars.rotation.y;
    sunGlow.position.copy(sunW).multiplyScalar(SUN_DIST);
  }

  // лазерная указка на мини-карте: если луч ушёл в космос (Луна, Солнце, звезда, просто небо), рисуем его отрезок от наблюдателя
  const miniLaserOn = $('miniLaser');
  miniLaserOn.checked = loadFlag('miniLaser', false);
  miniLaserOn.addEventListener('change', () => saveFlag('miniLaser', miniLaserOn.checked));
  const mlGeo = new THREE.BufferGeometry();
  mlGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  mlGeo.getAttribute('position').setUsage(THREE.DynamicDrawUsage);
  const mlLine = new THREE.Line(mlGeo, new THREE.LineBasicMaterial({ color: 0xff4a3a, transparent: true, opacity: 0.95, depthTest: false }));
  const mlEndGeo = new THREE.BufferGeometry();
  mlEndGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  mlEndGeo.getAttribute('position').setUsage(THREE.DynamicDrawUsage);
  const mlEnd = new THREE.Points(mlEndGeo, new THREE.PointsMaterial({ color: 0xff7a62, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
  mlLine.frustumCulled = mlEnd.frustumCulled = false; mlLine.renderOrder = mlEnd.renderOrder = 10; mlLine.visible = mlEnd.visible = false;
  gScene.add(mlLine, mlEnd);
  const mlA = new THREE.Vector3(), mlB = new THREE.Vector3(), mlUp = new THREE.Vector3(), mlE = new THREE.Vector3(), mlN = new THREE.Vector3(), mlW = new THREE.Vector3();
  function updateMiniLaser() {
    const show = miniLaserOn.checked && measure && measure.space;
    mlLine.visible = mlEnd.visible = !!show;
    if (!show) return;
    obsGroup.updateWorldMatrix(true, false);
    obsGroup.getWorldPosition(mlA);                                     // начало: наблюдатель на глобусе
    if (measure.space === 'moon') { gMoon.updateWorldMatrix(true, false); gMoon.getWorldPosition(mlB); }
    else if (measure.space === 'sun') mlB.copy(sunGlow.position);
    else {                                                              // звезда или небо: направление из мировых осей неба в оси Земли
      measure.world(mlW).normalize();
      const la = observer.lat * DEG, lo = observer.lon * DEG;
      mlUp.set(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
      mlE.set(-Math.sin(lo), 0, -Math.cos(lo)); mlN.crossVectors(mlUp, mlE);
      mlB.set(0, 0, 0).addScaledVector(mlE, -mlW.x).addScaledVector(mlUp, mlW.y).addScaledVector(mlN, mlW.z);   // мир: −X восток, +Z север
      earth.updateWorldMatrix(true, false);
      mlB.transformDirection(earth.matrixWorld).multiplyScalar(60).add(mlA);
    }
    const p = mlGeo.getAttribute('position').array;
    p[0] = mlA.x; p[1] = mlA.y; p[2] = mlA.z; p[3] = mlB.x; p[4] = mlB.y; p[5] = mlB.z;
    mlGeo.getAttribute('position').needsUpdate = true;
    const e = mlEndGeo.getAttribute('position').array; e[0] = mlB.x; e[1] = mlB.y; e[2] = mlB.z;
    mlEndGeo.getAttribute('position').needsUpdate = true;
  }

  // метка «Солнце» у края мини-карты, когда далёкое солнце вне кадра
  const gsun = $('gsun'), gsunArrow = gsun.firstChild;
  const gd = new THREE.Vector3(), gp = new THREE.Vector3();
  const gmoon = $('gmoon'), gmoonArrow = gmoon.firstChild, gMoonWorld = new THREE.Vector3();
  function updateGlobeSunMark() {
    gd.copy(sunW).transformDirection(gCam.matrixWorldInverse);
    gp.copy(sunGlow.position).project(gCam);
    placeEdgeMark(gsun, gsunArrow);
  }
  function updateGlobeMoonMark() {
    if (!gMoonRoot.visible) { gmoon.hidden = true; return; }
    gMoon.getWorldPosition(gMoonWorld);
    gd.copy(gMoonWorld).sub(gCam.position).transformDirection(gCam.matrixWorldInverse);
    gp.copy(gMoonWorld).project(gCam);
    // в кадре, но крошечная (настоящий масштаб): подпись рядом с точкой и стрелка к ней; крупную Луну не подписываем
    const inFrame = gd.z < 0 && Math.abs(gp.x) < 0.95 && Math.abs(gp.y) < 0.95;
    const pxR = 0.2727 / gMoonWorld.distanceTo(gCam.position) * (gH / 2) / Math.tan(gCam.fov * DEG / 2);
    if (inFrame && pxR < 12) {
      gmoon.hidden = false;
      const x = (gp.x + 1) / 2 * gW, y = (1 - gp.y) / 2 * gH, right = x < gW - 80, up = y > 24;
      gmoonArrow.style.transform = `rotate(${(right ? (up ? 135 : -135) : (up ? 45 : -45))}deg)`;
      gmoon.style.flexDirection = right ? 'row' : 'row-reverse';
      gmoon.style.transform = `translate(${x + (right ? 8 : -8 - gmoon.offsetWidth)}px, ${y + (up ? -22 : 6)}px)`;
      return;
    }
    placeEdgeMark(gmoon, gmoonArrow);
  }
  // el уже знает направление в gd (в системе камеры) и экранную точку gp: прячем, если предмет в кадре, иначе ставим стрелку у края
  function placeEdgeMark(gsun, gsunArrow) {
    if (gd.z < 0 && Math.abs(gp.x) < 0.95 && Math.abs(gp.y) < 0.95) { gsun.hidden = true; return; }
    gsun.hidden = false;
    let dx = gd.x, dy = gd.y;
    if (gd.z < 0 && Math.abs(gp.x) < 50) { dx = gp.x; dy = gp.y; }
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const hx = gW / 2 - 12, hy = gH / 2 - 12;
    const k = Math.min(Math.abs(dx) > 1e-6 ? hx / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? hy / Math.abs(dy) : Infinity);
    const x = gW / 2 + dx * k, y = gH / 2 - dy * k;
    gsunArrow.style.transform = `rotate(${Math.atan2(-dy, dx)}rad)`;
    gsun.style.flexDirection = dx < 0 ? 'row' : 'row-reverse';
    const bw = gsun.offsetWidth, bh = gsun.offsetHeight;
    const tx = Math.max(2, Math.min(gW - bw - 2, x - (dx < 0 ? 4 : bw - 4)));
    const ty = Math.max(2, Math.min(gH - bh - 2, y - bh / 2));
    gsun.style.transform = `translate(${tx}px, ${ty}px)`;
  }

  function placeGlobeCam() {
    const c = Math.cos(orb.phi);
    gCam.position.set(gTarget.x + orb.r * c * Math.cos(orb.theta), gTarget.y + orb.r * Math.sin(orb.phi), gTarget.z + orb.r * c * Math.sin(orb.theta));
    gCam.lookAt(gTarget);
  }
  placeGlobeCam();

  // клик/перетаскивание по Земле — перенос наблюдателя; по фону — облёт
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function hitEarth(e) {
    const r = gCanvas.getBoundingClientRect();
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, gCam);
    const h = ray.intersectObject(earth, false)[0];
    return h ? h.point : null;
  }
  function moveObserverTo(pt) {
    observerSite = -1;
    const l = earth.worldToLocal(pt.clone()).normalize();
    observer.lat = Math.asin(Math.max(-1, Math.min(1, l.y))) / DEG;
    observer.lon = Math.atan2(-l.z, l.x) / DEG;
    placeObserver();
  }
  let gDrag = null;
  gCanvas.addEventListener('contextmenu', e => e.preventDefault());                     // ПКМ на мини-карте: без меню «Сохранить изображение»
  gCanvas.parentElement.addEventListener('contextmenu', e => e.preventDefault());
  gCanvas.addEventListener('pointerdown', e => {
    if (e.button === 0) {                                                               // ЛКМ: перенос наблюдателя, только если нажали на саму Землю
      const p = hitEarth(e);
      gCanvas.setPointerCapture(e.pointerId);
      if (p) { gDrag = { mode: 'move' }; moveObserverTo(p); }
      else { gDrag = { mode: 'orbit', x: e.clientX, y: e.clientY, theta: orb.theta, phi: orb.phi }; gCanvas.classList.add('drag'); }   // мимо Земли ЛКМ — облёт камеры
    } else if (e.button === 2) {                                                        // ПКМ: облёт камеры мини-карты (в любом месте)
      gCanvas.setPointerCapture(e.pointerId);
      gDrag = { mode: 'orbit', x: e.clientX, y: e.clientY, theta: orb.theta, phi: orb.phi }; gCanvas.classList.add('drag');
    }
  });
  gCanvas.addEventListener('pointermove', e => {
    if (!gDrag) { gCanvas.classList.toggle('over-earth', !!hitEarth(e)); return; }
    if (gDrag.mode === 'move') { const p = hitEarth(e); if (p) moveObserverTo(p); }
    else {
      orb.theta = gDrag.theta + (e.clientX - gDrag.x) * 0.01;
      orb.phi = Math.max(-1.4, Math.min(1.4, gDrag.phi + (e.clientY - gDrag.y) * 0.01));
      placeGlobeCam();
    }
  });
  const gEnd = () => { gDrag = null; gCanvas.classList.remove('drag'); };
  gCanvas.addEventListener('pointerup', gEnd);
  gCanvas.addEventListener('pointercancel', gEnd);
  gCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    orb.r = Math.max(3.2, Math.min(160, orb.r * (1 + e.deltaY * 0.001)));   // до 160: видно и Землю, и Луну на настоящем расстоянии
    placeGlobeCam();
  }, { passive: false });

  let gW = 1, gH = 1;
  function sizeGlobe() {
    const w = gCanvas.clientWidth, h = gCanvas.clientHeight;
    if (!w || !h) return;
    gW = w; gH = h;
    gRenderer.setSize(w, h, false);
    gCam.aspect = w / h;
    gCam.updateProjectionMatrix();
  }
  if (window.ResizeObserver) new ResizeObserver(sizeGlobe).observe(gCanvas);

  // ================== РАЗМЕРЫ ==================
  let panelRects = [];
  function resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    applyZoom();
    placeTicks();
    placeMonths();
    sizeGlobe();
    panelRects = [$('clockPanel').getBoundingClientRect(), $('zoomPanel').getBoundingClientRect(), $('globePanel').getBoundingClientRect()];
    if (!compass.hidden) panelRects.push(compass.getBoundingClientRect());
  }
  addEventListener('resize', resize);
  applyCompass();

  // ================== ЦИКЛ ==================
  let last = performance.now();
  // ---------- Луна: положение, фаза, свет, ослабление звёзд, мини-карта ----------
  const moonState = { illum: 0, waxing: true, on: true };
  const mDir = new THREE.Vector3(), mSun = new THREE.Vector3(), mW = new THREE.Vector3(), mQ = new THREE.Quaternion(), mQi = new THREE.Quaternion();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), en = new THREE.Vector3(), basisM = new THREE.Matrix4();
  const skyConv = (v, out) => out.set(-v[1], v[2], -v[0]);                        // экваториальный J2000 → система звёздной сферы
  const moonOut = { dir: new THREE.Vector3(0, -1, 0), k: 0 };
  function updateMoon(sol, day) {
    const on = moonOn.checked;
    moonState.on = on;
    skyMoon.visible = moonGlow.visible = gMoonRoot.visible = on;
    starMat.uniforms.uMoonK.value = 0;
    moonOut.k = 0;
    if (!on) return moonOut;
    const mp = Astro.moon(sol.jd), ph = Astro.moonPhase(sol.jd), sn = Astro.sun(sol.jd);
    moonState.illum = ph.illum; moonState.waxing = ph.waxing; moonState.ang = ph.angRadius; moonState.distKm = mp.dist;
    skyConv(Astro.unit(mp.ra, mp.dec), mDir);
    skyMoon.position.copy(mDir).multiplyScalar(880);
    skyMoon.scale.setScalar(880 * Math.tan(ph.angRadius));
    MoonKit.orient(skyMoon.position, mQ);
    skyMoon.quaternion.copy(mQ);
    moonGlow.position.copy(mDir).multiplyScalar(885);
    skyConv(Astro.unit(sn.ra, sn.dec), mSun);
    mQi.copy(mQ).invert();
    mW.copy(mDir).transformDirection(spin.matrixWorld);                             // направление на Луну в мире, +Y — зенит
    const alt = mW.y, up = THREE.MathUtils.smoothstep(alt, -0.05, 0.15);
    const hz = THREE.MathUtils.smoothstep(alt, 0.0, 0.3);
    for (const u of [moonMat.uniforms, gMoonMat.uniforms]) {
      u.uSunObj.value.copy(mSun).applyQuaternion(mQi);
      u.uEarthshine.value = 0.025 + 0.06 * (1 - ph.illum);
    }
    moonMat.uniforms.uDay.value = day;
    moonMat.uniforms.uTint.value.set(1, 0.78 + 0.22 * hz, 0.55 + 0.45 * hz);        // у горизонта Луна краснеет
    starMat.uniforms.uMoon.value.copy(mDir);
    starMat.uniforms.uMoonK.value = ph.illum * up * 0.8;
    moonGlow.material.opacity = Math.pow(ph.illum, 1.6) * (1 - day) * up * 0.9;
    // мини-карта
    const moonR = mp.dist / EARTH_R_KM;
    gMoon.position.copy(mDir).multiplyScalar(moonR);
    gMoon.quaternion.copy(mQ);
    const T = (sol.jd - 2451545.0) / 36525, node = Astro.moonNode(sol.jd), i = Astro.MOON_INCL;
    const a = Astro.eclVec(node, 0), b = Astro.eclVec(node + Math.PI / 2, 0), p = Astro.eclVec(0, Math.PI / 2);
    skyConv([a[0], a[1], a[2]], e1);
    e2.set(0, 0, 0).add(skyConv([b[0], b[1], b[2]], mSun.clone()).multiplyScalar(Math.cos(i))).add(skyConv([p[0], p[1], p[2]], mSun.clone()).multiplyScalar(Math.sin(i)));
    en.crossVectors(e1, e2);
    gOrbit.matrix.makeBasis(e1, e2, en).scale(mSun.set(moonR, moonR, moonR)); gOrbit.matrixWorldNeedsUpdate = true;
    moonOut.dir.copy(mW);
    moonOut.k = 0.3 * Math.pow(ph.illum, 1.2) * up;                                   // лунный свет для ландшафта
    return moonOut;
  }


  // ---------- путь Солнца и Луны по небу: лента ±12 часов вокруг текущего момента + часовые отметки ----------
  const PATH_R = 985, HOUR = 3.6e6, yAxisV = new THREE.Vector3(0, 1, 0);
  const pathTv = new THREE.Vector3();
  function pathAt(kind, ms, out) {                               // направление на тело в мировых осях (+Y — зенит) в момент ms
    const sol = solar(ms), sk = skySun(sol, observer.lat, observer.lon);
    if (kind === 'sun') return out.copy(sk.dir);
    const mp = Astro.moon(sol.jd);
    skyConv(Astro.unit(mp.ra, mp.dec), out);
    return out.applyAxisAngle(yAxisV, -sk.lst).applyAxisAngle(xAxis, Math.PI / 2 - observer.lat * DEG);
  }
  const pathMat = rgb => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uPx: { value: 0.001 }, uColor: { value: new THREE.Color(rgb) } },
    vertexShader: `
      attribute vec3 aDir; attribute float aSide; attribute float aT;
      uniform float uPx; varying float vA;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 t = normalize((modelViewMatrix * vec4(aDir, 0.0)).xyz);
        vec3 s = normalize(cross(t, vec3(0.0, 0.0, 1.0)));
        mv.xyz += s * aSide * 1.6 * uPx * max(-mv.z, 1.0);
        vA = smoothstep(0.0, 0.02, aT) * smoothstep(1.0, 0.98, aT) * (position.y > 0.0 ? 1.0 : 0.3);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; varying float vA; void main(){ gl_FragColor = vec4(uColor, vA * 0.8); }`,
  });
  const skyPaths = ['sun', 'moon'].map(kind => {
    const geo = new THREE.BufferGeometry(), mesh = new THREE.Mesh(geo, pathMat(kind === 'sun' ? 0xffd27a : 0xa9c8ff));
    mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.visible = false; scene.add(mesh);
    const flag = kind === 'sun' ? 'pathSun' : 'pathMoon', btn = $(flag);
    const P = { kind, geo, mesh, btn, on: loadFlag(flag, false), center: 0, key: '', marks: [], step: (kind === 'sun' ? 5 : 10) * 60000 };
    const set = on => { P.on = on; btn.setAttribute('aria-pressed', String(on)); saveFlag(flag, on); P.key = ''; };
    btn.setAttribute('aria-pressed', String(P.on));
    btn.addEventListener('click', () => set(!P.on));
    return P;
  });
  function buildPath(P) {
    const step = P.step, n = Math.round(24 * HOUR / step) + 1, t0 = P.center - 12 * HOUR, v = pathTv;
    const pos = new Float32Array(n * 3), dir = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pathAt(P.kind, t0 + i * step, v); pos[i * 3] = v.x * PATH_R; pos[i * 3 + 1] = v.y * PATH_R; pos[i * 3 + 2] = v.z * PATH_R; }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3;
      for (let k = 0; k < 3; k++) dir[i * 3 + k] = pos[b + k] - pos[a + k];
    }
    const pa = new Float32Array(n * 6), da = new Float32Array(n * 6), sa = new Float32Array(n * 2), ta = new Float32Array(n * 2), idx = [];
    for (let i = 0; i < n; i++) for (let s = 0; s < 2; s++) {
      const j = i * 2 + s;
      for (let k = 0; k < 3; k++) { pa[j * 3 + k] = pos[i * 3 + k]; da[j * 3 + k] = dir[i * 3 + k]; }
      sa[j] = s ? 1 : -1; ta[j] = i / (n - 1);
      if (i < n - 1 && !s) idx.push(j, j + 1, j + 2, j + 1, j + 3, j + 2);
    }
    const g = P.geo;
    g.setAttribute('position', new THREE.BufferAttribute(pa, 3)); g.setAttribute('aDir', new THREE.BufferAttribute(da, 3));
    g.setAttribute('aSide', new THREE.BufferAttribute(sa, 1)); g.setAttribute('aT', new THREE.BufferAttribute(ta, 1)); g.setIndex(idx);
    P.ends = [new THREE.Vector3(pos[0], pos[1], pos[2]), new THREE.Vector3(pos[(n - 1) * 3], pos[(n - 1) * 3 + 1], pos[(n - 1) * 3 + 2])];
    P.marks = [];                                                 // отметки по целым местным часам
    const z = zoneH() * HOUR;
    for (let ms = Math.ceil((t0 + z) / HOUR) * HOUR - z; ms <= P.center + 12 * HOUR; ms += HOUR) {
      const hh = Math.round(mod((ms + z) / HOUR, 24)) % 24;
      P.marks.push({ v: pathAt(P.kind, ms, new THREE.Vector3()).multiplyScalar(PATH_R), h: hh });
    }
  }
  function updatePaths() {
    const px = 2 * Math.tan(camera.fov * DEG / 2) / Math.max(1, innerHeight);
    const key = observer.lat.toFixed(3) + '|' + observer.lon.toFixed(3);
    for (const P of skyPaths) {
      P.mesh.visible = P.on;
      if (!P.on) continue;
      if (P.key !== key || Math.abs(simTime - P.center) > 4 * 60000) { P.key = key; P.center = simTime; buildPath(P); }
      P.mesh.material.uniforms.uPx.value = px;
    }
  }
  const pathP = new THREE.Vector3();
  // значки «?» на концах дуги Луны, где она не замыкается: при наведении объясняют, почему разрыв
  const gapIcons = [0, 1].map(() => {
    const el = document.createElement('div');
    el.className = 'path-info'; el.textContent = '?'; el.hidden = true;
    labels.after(el);                                        // сразу за слоем подписей: панели интерфейса лежат поверх
    return el;
  });
  function drawGapIcons() {
    const P = skyPaths[1], W = innerWidth, H = innerHeight;
    gapIcons.forEach((el, i) => {
      let vis = false;
      if (P.on && P.ends) {
        pathP.copy(P.ends[i]).project(camera);
        vis = pathP.z < 1 && P.ends[i].y > 0 && Math.abs(pathP.x) < 1 && Math.abs(pathP.y) < 1;
        if (vis) el.style.transform = `translate(${(pathP.x + 1) / 2 * W - 10}px, ${(1 - pathP.y) / 2 * H - 10}px)`;
      }
      if (el.hidden === vis) el.hidden = !vis;
      if (vis) el.dataset.tip = t('pathGapTip');
    });
  }
  function drawPaths() {
    drawGapIcons();
    if (!skyPaths.some(P => P.on)) return;
    const dpr = Math.min(devicePixelRatio, 2), W = labels.clientWidth, H = labels.clientHeight, c = lctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.font = '600 11px Manrope, system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'bottom';
    for (const P of skyPaths) {
      if (!P.on) continue;
      const col = P.kind === 'sun' ? '255,214,130' : '176,205,255';
      for (const m of P.marks) {
        if (m.v.y < 0) continue;
        pathP.copy(m.v).project(camera);
        if (pathP.z >= 1 || Math.abs(pathP.x) > 1.05 || Math.abs(pathP.y) > 1.05) continue;
        const x = (pathP.x + 1) / 2 * W, y = (1 - pathP.y) / 2 * H;
        c.fillStyle = `rgba(${col},.95)`; c.beginPath(); c.arc(x, y, 3, 0, 6.2832); c.fill();
        c.strokeStyle = 'rgba(10,16,30,.7)'; c.lineWidth = 1; c.stroke();
        if (m.h % 2 === 0 || zoom > 3) {
          const label = m.h + ':00';
          c.lineWidth = 3; c.strokeStyle = 'rgba(8,12,24,.65)'; c.strokeText(label, x, y - 7);
          c.fillStyle = `rgba(${col},1)`; c.fillText(label, x, y - 7);
        }
      }
    }
  }


  // ---------- сетки как в Stellarium: азимутальная (привязана к горизонту) и экваториальная (вращается со звёздами) ----------
  // Обе описываются «долготой» и «широтой» на сфере: у азимутальной это азимут и высота, у экваториальной — прямое восхождение и склонение.
  const GRID_R = 990;
  function makeGrid(id, o) {
    const on = $(id); on.checked = loadFlag(id, false);
    const g = { on, o, lines: null, bold: null };
    const v = (lon, lat) => o.vec(lon * DEG, lat * DEG).multiplyScalar(GRID_R);
    const reg = [], bld = [];
    const push = (arr, a, b) => arr.push(a.x, a.y, a.z, b.x, b.y, b.z);
    for (let lat = -80; lat <= 80; lat += o.latStep) {                 // параллели (круги высоты / склонения)
      if (lat === 0 && o.noZero) continue;                            // линию прямо на горизонте не рисуем: там и так край земли
      const arr = lat === 0 ? bld : reg;
      for (let lon = 0; lon < 360; lon += 5) push(arr, v(lon, lat), v(lon + 5, lat));
    }
    for (let lon = 0; lon < 360; lon += o.lonStep) {                   // меридианы (линии азимута / часовые круги)
      for (let lat = -90; lat < 90; lat += 5) push(reg, v(lon, lat), v(lon, lat + 5));
    }
    const mk = (arr, opacity) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
      const m = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: o.color, transparent: true, opacity, depthWrite: false, fog: false }));
      m.frustumCulled = false; m.renderOrder = 2; m.visible = false; o.parent.add(m);
      return m;
    };
    g.lines = mk(reg, 0.26); g.bold = mk(bld, 0.7);
    on.addEventListener('change', () => saveFlag(id, on.checked));
    return g;
  }
  const grids = [
    makeGrid('gridAz', { parent: scene, color: 0xffffff, noZero: true, lonStep: 10, latStep: 10, world: null,
      vec: (lo, la) => new THREE.Vector3(-Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)),
      lonOf: v => Math.atan2(-v.x, v.z), lonName: d => d + '°', latName: d => d + '°' }),
    makeGrid('gridEq', { parent: spin, color: 0xf9bd5c, lonStep: 15, latStep: 10, world: spin,
      vec: (lo, la) => new THREE.Vector3(-Math.cos(la) * Math.sin(lo), Math.sin(la), -Math.cos(la) * Math.cos(lo)),
      lonOf: v => Math.atan2(-v.x, -v.z),
      lonName: d => (d / 15) + (I18N.lang === 'ru' ? 'ч' : 'h'), latName: d => (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d) + '°' }),
  ];
  const grF = new THREE.Vector3(), grP = new THREE.Vector3(), grW = new THREE.Vector3(), grInv = new THREE.Matrix4();
  // те же сетки на мини-карте: «клетка» вокруг Земли. Азимутальная — сфера вокруг Земли, ориентированная по наблюдателю (линии сходятся в его зените и надире),
  // экваториальная — сфера вокруг Земли в системе звёзд (линии сходятся на небесных полюсах, Земля вращается внутри)
  function miniGrid(vec, lonStep, latStep, latMin, latMax, color, opacity, R) {
    const arr = [], v = (lo, la) => vec(lo * DEG, la * DEG).multiplyScalar(R);
    const push = (p, q) => arr.push(p.x, p.y, p.z, q.x, q.y, q.z);
    for (let la = latMin; la <= latMax; la += latStep) for (let lo = 0; lo < 360; lo += 5) push(v(lo, la), v(lo + 5, la));
    for (let lo = 0; lo < 360; lo += lonStep) for (let la = latMin; la < latMax; la += 5) push(v(lo, la), v(lo, la + 5));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
    const m = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    m.frustumCulled = false; m.visible = false;
    return m;
  }
  const miniAz = miniGrid((lo, la) => new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)), 15, 15, -75, 75, 0xffffff, 0.5, 1.22);
  miniAz.matrixAutoUpdate = false; earth.add(miniAz);
  const miniEq = miniGrid(grids[1].o.vec, 30, 15, -75, 75, 0xf9bd5c, 0.45, 1.45 / 0.28);
  gStars.add(miniEq);
  const mgUp = new THREE.Vector3(), mgEast = new THREE.Vector3(), mgNorth = new THREE.Vector3();
  function updateGrids() {
    for (const g of grids) g.lines.visible = g.bold.visible = g.on.checked;
    miniAz.visible = grids[0].on.checked; miniEq.visible = grids[1].on.checked;
    if (miniAz.visible) {
      const la = observer.lat * DEG, lo = observer.lon * DEG;
      mgUp.set(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
      mgEast.set(-Math.sin(lo), 0, -Math.cos(lo));
      mgNorth.crossVectors(mgUp, mgEast);
      miniAz.matrix.makeBasis(mgEast, mgUp, mgNorth);
      miniAz.matrixWorldNeedsUpdate = true;
    }
  }
  function drawGrids() {
    if (!grids.some(g => g.on.checked)) return;
    const dpr = Math.min(devicePixelRatio, 2), W = labels.clientWidth, H = labels.clientHeight, c = lctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.globalAlpha = 0.9;
    camera.getWorldDirection(grF);
    const put = (g, lon, lat, text) => {                              // подпись в точке (lon, lat) сетки, если она на экране и над горизонтом
      grP.copy(g.o.vec(lon * DEG, lat * DEG)).multiplyScalar(GRID_R);
      grW.copy(grP); if (g.o.world) grW.applyMatrix4(g.o.world.matrixWorld);
      if (grW.y < 5) return;
      grW.project(camera);
      if (grW.z >= 1 || Math.abs(grW.x) > 0.96 || Math.abs(grW.y) > 0.94) return;
      const x = (grW.x + 1) / 2 * W, y = (1 - grW.y) / 2 * H, col = '#' + g.o.color.toString(16).padStart(6, '0');
      c.lineWidth = 3; c.strokeStyle = 'rgba(8,12,24,.7)'; c.strokeText(text, x, y);
      c.fillStyle = col; c.fillText(text, x, y);
    };
    for (const g of grids) {
      if (!g.on.checked) continue;
      const o = g.o;
      grP.copy(grF); if (o.world) grP.transformDirection(grInv.copy(o.world.matrixWorld).invert());
      const lon0 = Math.round((((o.lonOf(grP) / DEG) % 360) + 360) % 360 / o.lonStep) * o.lonStep;           // ближайший к центру взгляда меридиан
      const lat0 = Math.max(-80, Math.min(80, Math.round(Math.asin(Math.max(-1, Math.min(1, grP.y))) / DEG / 10) * 10));   // и параллель
      for (let lat = -80; lat <= 80; lat += 10) if (lat !== lat0 && !(lat === 0 && o.noZero)) put(g, lon0, lat, o.latName(lat));          // подписи параллелей — на меридиане у центра
      for (let lon = 0; lon < 360; lon += (o.lonStep === 10 ? 30 : o.lonStep)) put(g, lon, lat0, o.lonName(lon));   // подписи меридианов — на параллели у центра
    }
    c.globalAlpha = 1;
  }

  // ---------- «Защита от Солнца»: тёмные очки, когда Солнце приближено слишком близко ----------
  // Сила фильтра = (видимый размер диска Солнца в пикселях) × (Солнце в кадре) × (его не закрывают земля, дом или гора).
  // Затемнение включается быстро (глаз слепит сразу) и отпускает медленно, как адаптация зрения.
  const shadeEl = $('shades'), shadeChip = $('shadesChip'), shadeSw = $('shadeSwitch'), sv = new THREE.Vector3(), zero = new THREE.Vector3();
  let candK = 0, shadeK = 0;                           // candK — насколько фильтр был бы нужен, shadeK — что реально применено (с учётом тумблера)
  // тумблер на плашке и галочка в настройках — одно и то же значение
  const syncShadeSwitch = () => { shadeSw.setAttribute('aria-checked', String(shadeOn.checked)); shadeChip.classList.toggle('off', !shadeOn.checked); };
  shadeOn.addEventListener('change', syncShadeSwitch);
  shadeSw.addEventListener('click', () => { shadeOn.checked = !shadeOn.checked; shadeOn.dispatchEvent(new Event('change')); });
  syncShadeSwitch();
  function updateSunShade(dt) {
    let cand = 0;
    if (sunWorld.y > -0.05) {
      sv.copy(sunWorld).multiplyScalar(400).project(camera);
      if (sv.z < 1) {
        const edge = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(sv.x), Math.abs(sv.y)), 1.1, 1.6);   // пока диск хоть краем в кадре, защита полная
        const rad = 0.00465 * (innerHeight / 2) / Math.tan(camera.fov * DEG / 2);       // радиус диска Солнца на экране, px
        // как только диск стал крупнее порога, фильтр включается сразу и сильно (60%), а дальше с зумом дотемняется до максимума
        cand = rad >= 9 ? (0.6 + 0.4 * THREE.MathUtils.smoothstep(rad, 9, 40)) * edge : 0;
        if (cand > 0.02) {                                                              // луч на Солнце упирается в ландшафт — света в глаза нет
          mRay.set(zero, sunWorld);
          if (mRay.intersectObject(landscape.root, true)[0]) cand = 0;
        }
      }
    }
    // и включается, и снимается мгновенно: фильтр показывает ровно то, что нужно в этом кадре
    candK = cand;
    shadeK = shadeOn.checked ? candK : 0;
    const chipOp = THREE.MathUtils.smoothstep(candK, 0.1, 0.4);                          // плашка живёт, пока Солнце крупно в кадре, даже если защита выключена
    shadeChip.style.opacity = chipOp.toFixed(3);
    shadeChip.style.pointerEvents = chipOp > 0.5 ? 'auto' : 'none';
    // визор: резко опускается, когда защита нужна, и поднимается, когда нет; сила затемнения — по размеру Солнца
    const down = shadeK >= 0.004;
    if (down !== visorDown) { visorDown = down; shadeEl.dataset.state = down ? 'down' : 'up'; visorSound(down); }
    if (down) shadeEl.style.opacity = (shadeK * 0.94).toFixed(3);                        // при подъёме оставляем как есть, пока он уезжает вверх
  }
  // звук визора: тихий и «материальный» — короткий шорох воздуха, глухой стук корпуса и сухой щелчок защёлки.
  // Всё из фильтрованного шума и одного низкого синуса (без пил и квадратов, они звучат мультяшно); синтез на WebAudio, без файлов
  let audioCtx = null, lastVisorSnd = 0, visorDown = false;
  addEventListener('pointerdown', () => { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) {} }, { once: true });
  function visorSound(down) {
    const now = performance.now();
    if (!audioCtx || audioCtx.state !== 'running' || now - lastVisorSnd < 120) return;
    lastVisorSnd = now;
    const ctx = audioCtx, t0 = ctx.currentTime + 0.004;
    const master = ctx.createGain(); master.gain.value = 0.9;
    const soften = ctx.createBiquadFilter(); soften.type = 'lowpass'; soften.frequency.value = 7000;     // срезаем резкий верх
    master.connect(soften); soften.connect(ctx.destination);
    const noise = (len, type, f0, f1, q, peak, t) => {                                                    // всплеск шума через фильтр с плавающей частотой
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
      f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + len);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.012, len * 0.3)); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      src.connect(f); f.connect(g); g.connect(master); src.start(t);
    };
    const thump = (f0, f1, len, peak, t) => {                                                             // низкий стук: затухающий синус
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + len + 0.02);
    };
    if (down) {
      noise(0.11, 'bandpass', 2300, 1000, 0.9, 0.055, t0);                  // шорох воздуха при ходе вниз
      const tl = t0 + 0.105;                                                // защёлка в конце хода
      thump(135, 62, 0.07, 0.24, tl);                                       // глухой стук о корпус шлема
      noise(0.022, 'highpass', 1900, 2400, 0.7, 0.13, tl);                  // сухой щелчок
      noise(0.012, 'bandpass', 3300, 3000, 1.4, 0.06, tl + 0.034);          // тихий «так» второй пружины
    } else {
      noise(0.012, 'bandpass', 2700, 2500, 1.4, 0.1, t0);                   // расцепление защёлки
      thump(100, 70, 0.04, 0.08, t0);
      noise(0.1, 'bandpass', 1000, 2400, 0.9, 0.045, t0 + 0.02);            // шорох вверх
    }
  }

  // ---------- лазерная указка: ПКМ сразу показывает расстояние до того, на что указали ----------
  let lockStart = 0;
  const mAct = $('mAct'), mDot = $('mDot'), mCard = $('mCard'), mDist = $('mDist'), mName = $('mName'), mExtra = $('mExtra');
  const mRay = new THREE.Raycaster(), mNdc = new THREE.Vector2(), mV = new THREE.Vector3();
  const sunWorld = new THREE.Vector3(); let lastJD = 0;
  let measure = null;                                   // { world(out) — где сейчас цель в мире }
  const starDistLy = (() => { const b = Uint8Array.from(atob(STAR_DIST_B64), c => c.charCodeAt(0)), v = new DataView(b.buffer); return i => v.getUint16(i * 2, true); })();
  const starInfo = new Map(STAR_NAMES.map(n => [n[0], n]));
  const grp = n => new Intl.NumberFormat(t('locale')).format(Math.round(n));
  const fmtLight = sec => { if (sec < 60) return num(sec.toFixed(1)) + ' ' + t('unitS'); return Math.floor(sec / 60) + ' ' + t('unitMin') + ' ' + Math.round(sec % 60) + ' ' + t('unitS'); };
  function fmtMeters(m) { return m < 1000 ? grp(m) + ' ' + t('mUnit') : num((m / 1000).toFixed(m < 10000 ? 2 : 1)) + ' ' + t('kmUnit'); }
  function fmtKm(km) {
    if (km < 1e6) return grp(km) + ' ' + t('kmUnit');
    if (km < 1e9) return num((km / 1e6).toFixed(1)) + ' ' + t('mlnKm');
    return grp(km / 1e12) + ' ' + t('trlKm');
  }
  const LY_KM = 9.4607e12;
  const FLAT_LABELS = new Set(['ground', 'runway', 'taxiway', 'apron', 'road', 'sidewalk', 'path']);
  const planeExtra = p => grp(p.speed * 3.6) + ' ' + t('kmh') + ' · ' + t('mAlt') + ' ' + grp(p.alt) + ' ' + t('mUnit') + (t('mPhases')[p.phase] ? ' · ' + t('mPhases')[p.phase] : '');
  function setPlaneTrack(on) {
    trackPlane = on; lockStart = on ? performance.now() : 0;
    if (on) trackOff.yaw = trackOff.pitch = 0;
    if (on) { focusing = false; markStar = -1; if (focusMoon) setMoonFocus(false); if (follow.checked) { follow.checked = false; saveFlag('follow', false); } }
    updateFree();
  }
  // «233 года», «1 год», «5 лет»
  const yearsWord = n => I18N.lang !== 'ru' ? t('mYears') : (n % 10 === 1 && n % 100 !== 11 ? 'год' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'года' : 'лет');

  function pickTarget(cx, cy) {
    mNdc.set(cx / innerWidth * 2 - 1, -(cy / innerHeight) * 2 + 1);
    mRay.setFromCamera(mNdc, camera);
    const dir = mRay.ray.direction;
    // 1) ландшафт: ближайшее пересечение луча, расстояние в метрах
    const hit = mRay.intersectObject(landscape.root, true)[0];
    const pi = landscape.airport.info();
    if (pi.visible) {                                    // самолёт: мелкая цель, поэтому по угловой близости; ближе любой преграды
      const d = pi.pos.length(), a = Math.acos(Math.min(1, dir.dot(mV.copy(pi.pos).normalize())));
      // землю, полосу и перрон луч задевает у самых колёс раньше центра самолёта — они не считаются преградой
      let blocked = false;
      if (hit) { let o = hit.object; while (o && !o.userData.label) o = o.parent; const l = o && o.userData.label; blocked = hit.distance < d && l !== 'plane' && !FLAT_LABELS.has(l); }
      if (a < Math.max(camera.fov * DEG / innerHeight * 22, Math.atan(30 / d)) && !blocked) {
        const live = () => { const p = landscape.airport.info(); return { dist: fmtMeters(p.pos.length()), extra: planeExtra(p) }; };
        return { name: t('mObjects').plane, ...live(), live, world: out => out.copy(landscape.airport.info().pos), action: { label: () => t(trackPlane ? 'mRelease' : 'mTrack'), pressed: () => trackPlane, run: () => setPlaneTrack(!trackPlane) } };
      }
    }
    if (hit) {
      let o = hit.object; while (o && !o.userData.label) o = o.parent;
      const key = (o && o.userData.label) || 'ground', point = hit.point.clone();
      return { name: t('mObjects')[key], dist: fmtMeters(hit.distance), extra: key === 'mountain' || key === 'tower' ? t('mApprox') : '', world: out => out.copy(point) };
    }
    // 2) небо: Луна, Солнце, звёзды — по угловой близости луча (не меньше 16 пикселей экрана)
    const thr = camera.fov * DEG / innerHeight * 16, ang = v => Math.acos(Math.min(1, dir.dot(v)));
    if (moonState.on && ang(moonOut.dir) < Math.max(moonState.ang * 1.25, thr)) {
      const km = moonState.distKm;
      return { name: t('mObjects').moon, dist: fmtKm(km), extra: '≈ ' + num((km / 6371).toFixed(1)) + ' ' + t('mEarthR') + ' · ' + t('mLight') + ' ' + fmtLight(km / 299792.458), space: 'moon', world: out => out.copy(moonOut.dir).multiplyScalar(400),
        action: { label: () => t(focusMoon ? 'mRelease' : 'mTrackMoon'), pressed: () => focusMoon, run: () => setMoonFocus(!focusMoon) } };
    }
    if (ang(sunWorld) < Math.max(0.00465 * 1.4, thr)) {
      const au = Astro.sun(lastJD).distAU, km = au * 149597870.7;
      return { name: t('mObjects').sun, dist: fmtKm(km), extra: num(au.toFixed(3)) + ' ' + t('mAU') + ' · ' + t('mLight') + ' ' + fmtLight(km / 299792.458), space: 'sun', world: out => out.copy(sunWorld).multiplyScalar(400),
        action: { label: () => t(follow.checked ? 'mRelease' : 'mTrackSun'), pressed: () => follow.checked, run: () => setSunFollow(!follow.checked) } };
    }
    let best = -1, bestScore = Infinity;
    for (let i = 0; i < N; i++) {
      mV.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(spin.matrixWorld).normalize();
      const a = ang(mV);
      if (a < thr) { const sc = a / thr + (starMag[i] + 2) * 0.03; if (sc < bestScore) { bestScore = sc; best = i; } }
    }
    if (best >= 0) {
      const info = starInfo.get(best), ly = starDistLy(best), i = best;
      const name = info ? info[I18N.lang === 'ru' ? 2 : 1] : t('mObjects').star;
      const extra = t('mMag') + ' ' + num(starMag[i].toFixed(1)) + 'm' + (ly ? ' · ' + t('mLight') + ' ' + grp(ly) + ' ' + yearsWord(Math.round(ly)) : '');
      return { name, dist: ly ? (ly < 10 ? num(ly.toFixed(1)) : grp(ly)) + ' ' + t('lyUnit') : '—', extra: ly ? '≈ ' + fmtKm(ly * LY_KM) + ' · ' + extra : t('mNoData') + ' · ' + extra,
        space: 'dir', world: out => out.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(spin.matrixWorld) };
    }
    const d = dir.clone();
    return { name: t('mObjects').none, dist: '—', extra: '', space: 'dir', world: out => out.copy(d).multiplyScalar(400) };
  }
  function showMeasure(res) {
    measure = res;
    mDist.textContent = res.dist; mName.textContent = res.name; mExtra.textContent = res.extra; mExtra.hidden = !res.extra;
    mDot.hidden = mCard.hidden = false;
    mAct.hidden = !res.action;
    mCard.classList.toggle('has-act', !!res.action);
    if (res.action) { mAct.textContent = res.action.label(); mAct.setAttribute('aria-pressed', String(res.action.pressed())); }
  }
  function hideMeasure() { measure = null; mDot.hidden = mCard.hidden = true; }
  // цель следует за точкой в мире: небо вращается, камера двигается — красная точка и карточка едут вместе
  // Рамка захвата цели, как у ЗРК «Панцирь»: угловые скобки вокруг самолёта сжимаются в момент захвата, перекрестие и табличка
  // с дистанцией, скоростью и высотой едут вместе с целью.
  function drawTargetLock(c, W, H) {
    if (!trackPlane) return;
    const pi = landscape.airport.info();
    if (!pi.visible) return;
    mV.copy(pi.pos).project(camera);
    if (mV.z >= 1 || Math.abs(mV.x) > 1.2 || Math.abs(mV.y) > 1.2) return;
    const x = (mV.x + 1) / 2 * W, y = (1 - mV.y) / 2 * H, d = pi.pos.length();
    const pxPerM = (H / 2) / Math.tan(camera.fov * DEG / 2) / d;
    const age = Math.min(1, (performance.now() - lockStart) / 380), ease = 1 - Math.pow(1 - age, 3);
    const half = Math.max(22, 21 * pxPerM + 10) * (1 + (1 - ease) * 1.6), len = Math.max(9, half * 0.34);
    const red = age < 1 && Math.floor(age * 8) % 2 === 0 ? '#ffd2c2' : '#ff4a3a';
    c.save();
    c.globalAlpha = 0.35 + 0.65 * ease;
    c.strokeStyle = red; c.fillStyle = red; c.lineWidth = 2.2; c.lineCap = 'square';
    c.shadowColor = 'rgba(255,60,40,.85)'; c.shadowBlur = 8;
    c.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {                 // четыре угловые скобки
      const cx = x + sx * half, cy = y + sy * half;
      c.moveTo(cx - sx * len, cy); c.lineTo(cx, cy); c.lineTo(cx, cy - sy * len);
    }
    c.stroke();
    c.lineWidth = 1.4;                                                              // перекрестие в центре и риски по серединам сторон
    c.beginPath();
    c.moveTo(x - 7, y); c.lineTo(x - 2.5, y); c.moveTo(x + 2.5, y); c.lineTo(x + 7, y);
    c.moveTo(x, y - 7); c.lineTo(x, y - 2.5); c.moveTo(x, y + 2.5); c.lineTo(x, y + 7);
    for (const [ax, ay] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) { c.moveTo(x + ax * half, y + ay * half); c.lineTo(x + ax * (half - 5), y + ay * (half - 5)); }
    c.stroke();
    c.shadowBlur = 0;
    // табличка
    const l1 = (age < 1 ? t('lockAcquire') : t('lockTarget')) + ' · Boeing 737', l2 = fmtMeters(d), l3 = grp(pi.speed * 3.6) + ' ' + t('kmh') + ' · ' + grp(pi.alt) + ' ' + t('mUnit');
    c.font = '700 11px "JetBrains Mono", monospace'; const w1 = c.measureText(l1).width;
    c.font = '600 18px "JetBrains Mono", monospace'; const w2 = c.measureText(l2).width;
    c.font = '500 11px "JetBrains Mono", monospace'; const w3 = c.measureText(l3).width;
    const bw = Math.max(w1, w2, w3) + 16, bh = 62, right = x + half + 14 + bw < W - 6;
    const bx = right ? x + half + 10 : x - half - 10 - bw, by = Math.max(54, Math.min(H - bh - 6, y - bh / 2));
    c.fillStyle = 'rgba(10,16,30,.78)'; c.strokeStyle = 'rgba(255,74,58,.75)'; c.lineWidth = 1;
    c.beginPath(); c.roundRect ? c.roundRect(bx, by, bw, bh, 8) : c.rect(bx, by, bw, bh); c.fill(); c.stroke();
    c.textBaseline = 'alphabetic'; c.textAlign = 'left';
    c.fillStyle = '#ff6a5a'; c.font = '700 11px "JetBrains Mono", monospace'; c.fillText(l1, bx + 8, by + 16);
    c.fillStyle = '#fff'; c.font = '600 18px "JetBrains Mono", monospace'; c.fillText(l2, bx + 8, by + 38);
    c.fillStyle = 'rgba(200,220,255,.85)'; c.font = '500 11px "JetBrains Mono", monospace'; c.fillText(l3, bx + 8, by + 54);
    c.restore();
  }
  function updateMeasure() {
    if (!measure) return;
    if (measure.live) {                                  // самолёт летит: расстояние и скорость обновляем на лету
      if (!landscape.airport.info().visible) { hideMeasure(); return; }
      const v = measure.live();
      if (mDist.textContent !== v.dist) mDist.textContent = v.dist;
      if (mExtra.textContent !== v.extra) mExtra.textContent = v.extra;
    }
    if (measure.action) {                                // подпись и подсветка кнопки следуют за состоянием слежения
      const lbl = measure.action.label();
      if (mAct.textContent !== lbl) mAct.textContent = lbl;
      mAct.setAttribute('aria-pressed', String(measure.action.pressed()));
    }
    measure.world(mV).project(camera);
    if (mV.z >= 1 || Math.abs(mV.x) > 1.05 || Math.abs(mV.y) > 1.05) { mDot.style.visibility = mCard.style.visibility = 'hidden'; return; }
    const x = (mV.x + 1) / 2 * innerWidth, y = (1 - mV.y) / 2 * innerHeight;
    mDot.style.visibility = mCard.style.visibility = 'visible';
    mDot.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    const w = mCard.offsetWidth, h = mCard.offsetHeight;
    const cx = x + 18 + w > innerWidth - 8 ? x - 18 - w : x + 18, cy = y + 16 + h > innerHeight - 8 ? y - 16 - h : y + 16;
    mCard.style.transform = `translate(${Math.max(8, cx)}px, ${Math.max(8, cy)}px)`;
  }
  // ПКМ зажата + движение вверх-вниз = зум (вниз — отдаление, вверх — приближение); простой клик ПКМ по-прежнему показывает указку
  const rmbZoomOn = $('rmbZoomOn');
  rmbZoomOn.checked = loadFlag('rmbZoom', true);
  rmbZoomOn.addEventListener('change', () => saveFlag('rmbZoom', rmbZoomOn.checked));
  let rmb = null, rmbMoved = false;
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 2 || !rmbZoomOn.checked) return;
    rmb = { x: e.clientX, y: e.clientY, y0: e.clientY, id: e.pointerId }; rmbMoved = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', e => {
    if (!rmb || !(e.buttons & 2)) return;
    if (!rmbMoved && Math.abs(e.clientY - rmb.y0) < 4) return;
    if (!rmbMoved) { rmbMoved = true; canvas.classList.add('zooming'); hideMeasure && hideMeasure(); }
    zoomAt(zoom * Math.exp(-(e.clientY - rmb.y) * 0.006), rmb.x, rmb.y0);    // якорь — точка, где нажали ПКМ
    rmb.y = e.clientY;
  });
  const rmbEnd = e => { if (rmb && e.button !== 0) { rmb = null; canvas.classList.remove('zooming'); } };
  canvas.addEventListener('pointerup', rmbEnd);
  canvas.addEventListener('pointercancel', rmbEnd);
  // отпустили ПКМ после зума над другим элементом (панель, за краем окна) — браузер открыл бы своё меню: гасим его
  addEventListener('contextmenu', e => { if (rmbMoved) { e.preventDefault(); e.stopPropagation(); rmbMoved = false; } }, true);
  addEventListener('blur', () => { rmb = null; canvas.classList.remove('zooming'); });
  canvas.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (rmbMoved) { rmbMoved = false; return; }
    showMeasure(pickTarget(e.clientX, e.clientY));
  });
  mAct.addEventListener('click', () => { if (measure && measure.action) { measure.action.run(); hideMeasure(); } });   // после «Следить» плашка уходит, остаётся рамка захвата
  // нажатия на мини-карте (ЛКМ по Земле, ПКМ — облёт) указку не сбрасывают: на ней как раз смотрят луч
  document.addEventListener('pointerdown', e => { if (e.button === 0 && !mCard.contains(e.target) && !(e.target.closest && e.target.closest('.globe-wrap'))) hideMeasure(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideMeasure(); });

  // ---------- полный экран: клавиша F (на любой раскладке) и кнопка справа от версии ----------
  const fsBtn = $('fsBtn'), fsRoot = document.documentElement;
  const fsOn = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  function toggleFullscreen() {
    try {
      if (fsOn()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else (fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen).call(fsRoot);
    } catch (e) {}
  }
  const fsSync = () => fsBtn.setAttribute('aria-pressed', String(fsOn()));
  fsBtn.addEventListener('click', () => { toggleFullscreen(); fsBtn.blur(); });
  document.addEventListener('fullscreenchange', fsSync);
  document.addEventListener('webkitfullscreenchange', fsSync);
  addEventListener('keydown', e => {
    if (e.code !== 'KeyF' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && t.type !== 'checkbox' && t.type !== 'range' && t.type !== 'button')) return;   // не мешаем вводу текста (поиск звёзд)
    e.preventDefault(); toggleFullscreen();
  });

  let hudTick = 0;
  const focusV = new THREE.Vector3();
  const starWorld = (i, out) => out.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(spin.matrixWorld);
  initStarSearch({
    mag: i => starMag[i],
    night: () => starMat.uniforms.uNight.value,
    world: starWorld,
    focus(i) {
      if (follow.checked) { follow.checked = false; saveFlag('follow', false); }
      markStar = i; markUntil = performance.now() + 20000; focusing = true;
    },
  });
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    const ls = Math.log(speed), lt = Math.log(target);
    // разгон быстрее торможения: при разгоне время на малых скоростях почти не идёт, и медленный разгон ощущается как задержка
    const rate = lt > ls ? 9 : 3;
    speed = Math.exp(ls + (lt - ls) * (1 - Math.exp(-dt * rate)));
    if (!smooth.checked || Math.abs(target - speed) / target < 0.002) speed = target;
    if (!paused) {
      const raw = todLoc + dt * 1000 * speed, carry = Math.floor(raw / DAY);
      todLoc = mod(raw, DAY);
      if (carry) shiftDay(carry);                       // местная полночь: дата идёт дальше
    }
    if (zoneH() !== lastZone) setFromUtc(YEAR0 + doy * DAY + todLoc - lastZone * 3.6e6);   // другой пояс (смена наблюдателя): тот же момент времени, часы другие
    setSim();

    const sol = solar(simTime);
    const s = skySun(sol, observer.lat, observer.lon);
    sunWorld.copy(s.dir); lastJD = sol.jd;
    skyMat.uniforms.uSun.value.copy(s.dir);
    starMat.uniforms.uNight.value = 1 - THREE.MathUtils.smoothstep(s.dir.y, -0.21, -0.03);
    tilt.rotation.x = Math.PI / 2 - observer.lat * DEG;
    spin.rotation.y = -s.lst;
    tilt.updateMatrixWorld(true);
    const dayK = THREE.MathUtils.smoothstep(s.dir.y, -0.12, 0.25);
    const mo = updateMoon(sol, dayK);
    updatePaths();
    updateGrids();
    if (!paused) landscape.tick(dt * speed);       // самолёт живёт в том же ускоренном времени, что Солнце и Луна
    landscape.update(s.dir, now / 1000, always.checked && s.dir.y < 0, mo);
    if (trackPlane) {
      const pi = landscape.airport.info();
      if (!pi.visible) setPlaneTrack(false);
      else {
        const p = pi.pos, len = p.length();
        const ty = Math.PI - Math.atan2(-p.x, p.z) + trackOff.yaw, tp = Math.max(-1.4, Math.min(1.5, Math.asin(Math.max(-1, Math.min(1, p.y / len))) + trackOff.pitch));
        const k = speed > 3 ? 1 : 1 - Math.exp(-dt * 6);      // при ускорении самолёт быстрый: камера без запаздывания
        let dy = ty - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        yaw += dy * k; pitch += (tp - pitch) * k;
      }
    }
    if (focusMoon && moonState.on) {
      const ty = Math.PI - Math.atan2(-mo.dir.x, mo.dir.z) + trackOff.yaw, tp = Math.max(-1.4, Math.min(1.5, Math.asin(Math.max(-1, Math.min(1, mo.dir.y))) + trackOff.pitch));
      const k = 1 - Math.exp(-dt * 5);
      let dy = ty - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      yaw += dy * k; pitch += (tp - pitch) * k;
    }

    const sunAz = Math.atan2(-s.dir.x, s.dir.z);
    const sunAlt = Math.asin(Math.max(-1, Math.min(1, s.dir.y)));
    if (follow.checked) {
      const k = 1 - Math.exp(-dt * 5);
      let dy = (Math.PI - sunAz + trackOff.yaw) - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      yaw += dy * k;
      pitch += (Math.max(-1.4, Math.min(1.5, sunAlt + trackOff.pitch)) - pitch) * k;
    }
    if (focusing && !drag) {
      starWorld(markStar, focusV);
      const ty = Math.PI - Math.atan2(-focusV.x, focusV.z);
      const tp = Math.max(-1.4, Math.min(1.5, Math.asin(focusV.y / focusV.length())));
      const k = 1 - Math.exp(-dt * 5);
      let dy = ty - yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      yaw += dy * k; pitch += (tp - pitch) * k;
      if (zoom < 3) { zoom = Math.min(3, zoom * Math.exp(dt * 2.5)); applyZoom(); }
      if (Math.abs(dy) < 0.004 && Math.abs(tp - pitch) < 0.004 && zoom >= 3) focusing = false;
    }
    tickZoomUi(dt);
    if (!(follow.checked || focusMoon || trackPlane)) trackOff.yaw = trackOff.pitch = 0;   // отпустили цель — смещение забываем
    if (!drag || drag.tracking) yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));   // держим угол в [-π, π], иначе он копится за сутки
    camera.rotation.y = yaw;
    camera.rotation.x = pitch;
    camera.updateMatrixWorld();
    updateFov();

    for (const c of cards) {
      tmp.copy(c.v).project(camera);
      const vis = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
      c.el.hidden = !vis || compassOn.checked;
      if (vis) c.el.style.transform = `translate(${(tmp.x + 1) / 2 * innerWidth - 6}px, ${(1 - tmp.y) / 2 * innerHeight - 22}px)`;
    }

    const alt = Math.asin(Math.max(-1, Math.min(1, s.dir.y))) / DEG;
    skyMat.uniforms.uMarker.value = always.checked ? 1 : 0;
    updatePointer(s.dir, alt);
    drawCompass((Math.PI - yaw) / DEG, ((sunAz / DEG) + 360) % 360, alt);
    renderer.render(scene, camera);
    updateSunShade(dt);
    updateMeasure();
    drawStarLabels(starMat.uniforms.uNight.value);
    drawPaths();
    drawGrids();

    updateGlobe(sol);
    updateMiniLaser();
    gRenderer.render(gScene, gCam);
    updateGlobeSunMark();
    updateGlobeMoonMark();

    if (now - hudTick > 100) {
      hudTick = now;
      // местное время наблюдателя: пояс по долготе (15° = 1 час)
      const zone = zoneH();
      const local = todLoc;
      $('clock').textContent = fmtTime.format(new Date(local));
      if (!todActive) todIn.value = Math.floor(local / 60000);
      paintTodTrack(sol);
      updDaylen();
      syncDoy();
      // фаза одним взглядом: значок с освещённой частью и процент; название фазы — в подсказке
      const mi = $('moonInfo');
      mi.hidden = !moonState.on;
      if (moonState.on) {
        const k = moonState.illum, pct = Math.round(k * 100), rx = Math.abs(1 - 2 * k) * 7;
        $('moonLit').setAttribute('d', `M8 1A7 7 0 0 1 8 15A${rx.toFixed(2)} 7 0 0 ${k < 0.5 ? 0 : 1} 8 1Z`);
        $('moonLit').setAttribute('transform', moonState.waxing ? '' : 'translate(16 0) scale(-1 1)');
        $('moonPct').textContent = pct + '%';
        mi.title = t('moonPhases')[MoonKit.phaseKey(k, moonState.waxing)] + ' · ' + pct + '%';
      }
      $('zone').textContent = 'UTC' + (zone >= 0 ? '+' : '−') + Math.abs(zone);
      let az = Math.atan2(-s.dir.x, s.dir.z) / DEG; if (az < 0) az += 360;
      $('alt').textContent = alt.toFixed(1) + '°';
      $('az').textContent = az.toFixed(0) + '°';
      const shown = speed < 9.95 ? num(speed.toFixed(1).replace('.0', '')) : fmtNum.format(Math.round(speed));
      speedKnob.textContent = '×' + shown;               // текущая скорость живёт прямо в бегунке под кнопкой
    }
    saveHash(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // смена языка: форматы, подписи, которые строятся один раз, и немедленное обновление HUD
  I18N.onChange(() => {
    makeFormats();
    placeTicks(); placeMonths();
    $('pauseText').textContent = t(paused ? 'inPause' : 'playing');
    cards.forEach((c, i) => { c.el.textContent = t('cardinals')[i]; });
    placeObserver();
    hudTick = 0;
  });
})();
