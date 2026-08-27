// track_editor.src.js — KAYNAK dosya (ES module). Düzenledikten sonra şu komutla
// yeniden derle: npx esbuild track_editor.src.js --bundle --format=iife --outfile=track_editor.bundle.js
//
// Arkadaki parkur (yarışma pisti) salt-okunur bir referans olarak 3D sahnede
// gösterilir — değiştirilemez, taşınamaz, silinemez. Üzerine "--rota--" dosyaları
// opak renklerle bindirilebilir. Ayrıca kullanıcı "Rota Çiz" modunda tıklayarak
// turuncu, kendi rotasını çizebilir ve CSV olarak indirebilir.

import * as THREE from './three.module.js';
import { OrbitControls } from './OrbitControls.js';

const rawPoints = window.trackPoints;
const points = rawPoints.map(p => ({ lat: p[0], lon: p[1] }));

const container = document.getElementById('scene-container');
const pointCountEl = document.getElementById('pointCount');

// ---- projeksiyon: lat/lon -> düzlem metre koordinatları (X, Z) ----
let meanLatRad = 0;
let centerLat = 0, centerLon = 0;

function computeProjectionBasis() {
  const lats = points.map(p => p.lat);
  const lons = points.map(p => p.lon);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  centerLat = (minLat + maxLat) / 2;
  centerLon = (minLon + maxLon) / 2;
  meanLatRad = centerLat * Math.PI / 180;
}

function project(lat, lon) {
  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos(meanLatRad);
  const x = (lon - centerLon) * metersPerDegLon;
  const z = -(lat - centerLat) * metersPerDegLat; // kuzey -Z olacak şekilde
  return { x, z };
}

function unproject(x, z) {
  const metersPerDegLat = 111320;
  const metersPerDegLon = 111320 * Math.cos(meanLatRad);
  const lon = x / metersPerDegLon + centerLon;
  const lat = -z / metersPerDegLat + centerLat;
  return { lat, lon };
}

computeProjectionBasis();

function boundingDiagonal() {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  points.forEach(p => {
    const { x, z } = project(p.lat, p.lon);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  });
  return {
    minX, maxX, minZ, maxZ,
    width: maxX - minX,
    depth: maxZ - minZ,
    diagonal: Math.hypot(maxX - minX, maxZ - minZ) || 100
  };
}

const bounds = boundingDiagonal();
const pointRadius = Math.max(0.12, bounds.diagonal * 0.002);

// ---- three.js sahne kurulumu ----
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
scene.fog = new THREE.Fog(0x000000, bounds.diagonal * 0.8, bounds.diagonal * 3.5);

const camera = new THREE.PerspectiveCamera(55, container.clientWidth / container.clientHeight, 0.1, bounds.diagonal * 10);
camera.position.set(0, bounds.diagonal * 0.55, bounds.diagonal * 0.55);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(container.clientWidth, container.clientHeight);
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.update();

scene.add(new THREE.AmbientLight(0xffffff, 0.65));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
dirLight.position.set(bounds.diagonal * 0.4, bounds.diagonal, bounds.diagonal * 0.3);
scene.add(dirLight);

const LANE_WIDTH_M = 2.90; // her şerit arası mesafe
const gridSize = bounds.diagonal * 1.4;
const gridDivisions = Math.max(4, Math.round(gridSize / LANE_WIDTH_M));
const grid = new THREE.GridHelper(gridSize, gridDivisions, 0x333333, 0x1a1a1a);
scene.add(grid);

// ---- parkur (arkadaki harita): salt-okunur, kilitli, küçük ve yarı saydam noktalar ----
const WHITE = new THREE.Color(0xffffff);

const trackGeometry = new THREE.SphereGeometry(pointRadius, 10, 8);
const trackMaterial = new THREE.MeshStandardMaterial({
  color: WHITE,
  roughness: 0.5,
  metalness: 0.05,
  transparent: true,
  opacity: 0.35,
  depthWrite: false
});
const trackMesh = new THREE.InstancedMesh(trackGeometry, trackMaterial, points.length);
{
  const m = new THREE.Matrix4();
  points.forEach((p, i) => {
    const { x, z } = project(p.lat, p.lon);
    m.makeTranslation(x, 0, z);
    trackMesh.setMatrixAt(i, m);
  });
  trackMesh.instanceMatrix.needsUpdate = true;
}
scene.add(trackMesh);
pointCountEl.textContent = `${points.length} nokta (kilitli)`;

// ---- --rota-- dosyaları: parkuru referans alan, opak (şeffaf olmayan) rotalar ----
// routeMeshes[i]/routeColors[i]/routeCountEls[i], routeEntries[i][1] (pts) ile
// AYNI index'i paylaşır - bir noktayı silince o rotanın mesh'i YENIDEN
// KURULUP (InstancedMesh sayisi sabit oldugu icin) diziye TEKRAR yazilir;
// checkbox/"Rotadan Nokta Ekle" gibi her yer routeMeshes[i] UZERINDEN
// erisir, kapali degiskene degil - boylece yeniden kurulan mesh'i de gorur.
const routesList = document.getElementById('routesList');
const routeEntries = Object.entries(window.routeFiles || {});
const routeMeshes = [];
const routeColors = [];
const routeCountEls = [];

function colorForRoute(i, total) {
  const hue = (i * 360 / Math.max(total, 1)) / 360;
  return new THREE.Color().setHSL(hue, 0.85, 0.6);
}

function buildRouteMesh(pts, color) {
  const geometry = new THREE.SphereGeometry(pointRadius * 1.3, 10, 8);
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.05 });
  const count = Math.max(pts.length, 1);
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  const m = new THREE.Matrix4();
  pts.forEach(([lat, lon], j) => {
    const { x, z } = project(lat, lon);
    m.makeTranslation(x, 0, z);
    mesh.setMatrixAt(j, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

// Bir rotadan nokta SILINDIKTEN sonra cagrilir: eski mesh'i sahneden
// kaldirip atar, guncel routeEntries[i][1] ile YENIDEN kurar (InstancedMesh
// nokta sayisi olusturulduktan sonra degistirilemiyor).
function rebuildRouteAt(i) {
  const eskiMesh = routeMeshes[i];
  const gorunurdu = eskiMesh.visible;
  scene.remove(eskiMesh);
  eskiMesh.geometry.dispose();
  eskiMesh.material.dispose();

  const [, pts] = routeEntries[i];
  const yeniMesh = buildRouteMesh(pts, routeColors[i]);
  yeniMesh.visible = gorunurdu;
  scene.add(yeniMesh);
  routeMeshes[i] = yeniMesh;
  routeCountEls[i].textContent = pts.length;
}

routeEntries.forEach(([name, pts], i) => {
  const color = colorForRoute(i, routeEntries.length);
  routeColors.push(color);
  const routeMesh = buildRouteMesh(pts, color);
  routeMesh.visible = false;
  scene.add(routeMesh);
  routeMeshes.push(routeMesh);

  const row = document.createElement('label');
  row.className = 'routeRow';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = `#${color.getHexString()}`;
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.addEventListener('change', () => {
    routeMeshes[i].visible = checkbox.checked;
  });
  const label = document.createElement('span');
  label.className = 'rname';
  label.textContent = name;
  const count_ = document.createElement('span');
  count_.className = 'rcount';
  count_.textContent = pts.length;
  routeCountEls.push(count_);

  // "Rotadan Nokta Ekle"/"Nokta Sil" bu rotayi TARAYICI BELLEGINDE
  // degistiriyor - diske hic yazmiyordu ("degisiklikler kayboluyor" sikayeti
  // buydu). Kaydet, guncel routeEntries[i][1]'i sunucu.py'ye POST edip
  // GERCEK --rota--<name>.csv dosyasinin uzerine yazar (sunucu.py sadece
  // ONCEDEN VAR olan --rota-- dosyalarina izin verir, yeni dosya olusturmaz).
  const kaydetBtn = document.createElement('button');
  kaydetBtn.type = 'button';
  kaydetBtn.className = 'rsave';
  kaydetBtn.textContent = 'Kaydet';
  kaydetBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    const [, guncelPts] = routeEntries[i];
    kaydetBtn.disabled = true;
    kaydetBtn.textContent = '...';
    fetch('/kaydet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dosya: `--rota--${name}.csv`, noktalar: guncelPts }),
    })
      .then(r => r.json().then(veri => ({ ok: r.ok, veri })))
      .then(({ ok, veri }) => {
        kaydetBtn.textContent = ok ? 'Kaydedildi ✓' : `Hata: ${veri.hata || '?'}`;
        setTimeout(() => { kaydetBtn.textContent = 'Kaydet'; kaydetBtn.disabled = false; }, ok ? 1200 : 3000);
      })
      .catch(err => {
        kaydetBtn.textContent = 'Sunucuya ulaşılamadı';
        setTimeout(() => { kaydetBtn.textContent = 'Kaydet'; kaydetBtn.disabled = false; }, 3000);
      });
  });

  row.append(checkbox, swatch, label, count_, kaydetBtn);
  routesList.appendChild(row);
});

document.getElementById('showAllRoutes').addEventListener('click', () => {
  routeMeshes.forEach(m => { m.visible = true; });
  routesList.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = true; });
});

document.getElementById('hideAllRoutes').addEventListener('click', () => {
  routeMeshes.forEach(m => { m.visible = false; });
  routesList.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
});

// ---- --cizgi-- dosyaları: kalici ofsayt cizgileri (kirmizi, ikili nokta) ----
// rota_uret.py bu dosyalari duz [lat, lon] listesi olarak yazar; her ardisik
// 2 nokta AYRI bir cizgi segmenti sayilir (0-1, 2-3, 4-5, ...).
const RED = new THREE.Color(0xff2b2b);
const linesList = document.getElementById('linesList');
const lineFileEntries = Object.entries(window.lineFiles || {});
const lineGroupMeshes = [];

function segmentlereAyir(pts) {
  const segmentler = [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    segmentler.push([pts[i], pts[i + 1]]);
  }
  return segmentler;
}

function cizgiSegmentiOlustur(aLat, aLon, bLat, bLon, renk) {
  const a = project(aLat, aLon);
  const b = project(bLat, bLon);
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(a.x, pointRadius * 0.1, a.z),
    new THREE.Vector3(b.x, pointRadius * 0.1, b.z),
  ]);
  const material = new THREE.LineBasicMaterial({ color: renk, linewidth: 3 });
  return new THREE.Line(geometry, material);
}

lineFileEntries.forEach(([name, pts]) => {
  const group = new THREE.Group();
  group.visible = false;
  segmentlereAyir(pts).forEach(([[aLat, aLon], [bLat, bLon]]) => {
    group.add(cizgiSegmentiOlustur(aLat, aLon, bLat, bLon, RED));
  });
  scene.add(group);
  lineGroupMeshes.push(group);

  const row = document.createElement('label');
  row.className = 'lineRow';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.addEventListener('change', () => { group.visible = checkbox.checked; });
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  const label = document.createElement('span');
  label.className = 'rname';
  label.textContent = name;
  const count_ = document.createElement('span');
  count_.className = 'rcount';
  count_.textContent = Math.floor(pts.length / 2);

  row.append(checkbox, swatch, label, count_);
  linesList.appendChild(row);
});

document.getElementById('showAllLines').addEventListener('click', () => {
  lineGroupMeshes.forEach(g => { g.visible = true; });
  linesList.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = true; });
});

document.getElementById('hideAllLines').addEventListener('click', () => {
  lineGroupMeshes.forEach(g => { g.visible = false; });
  linesList.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
});

// ---- Gün Kombinasyonları: yarışma organizasyonunun gün bazinda acikladigi
// gorev noktasi kombinasyonlarini (days_data.js -> window.dayFiles) haritada
// gosterir. Gun + kombinasyon secilince o kombinasyonun TUM noktalari
// (start, gorev_N, park_giris...) sahnede isaretlenir; nokta listesinden
// birine tiklayinca kamera oraya odaklanir ve koordinatlari (lat/lon, yerel
// x/y, heading) panelde gosterilip tek tikla kopyalanabilir. ----
const dayFiles = window.dayFiles || {};
const dayNames = Object.keys(dayFiles);
const daysPanel = document.getElementById('daysPanel');
const dayTabsEl = document.getElementById('dayTabs');
const comboSelectEl = document.getElementById('comboSelect');
const pointListEl = document.getElementById('pointList');
const pointInfoEl = document.getElementById('pointInfo');

let activeDay = dayNames[0] || null;
const comboMarkerGroup = new THREE.Group();
scene.add(comboMarkerGroup);

const NOKTA_RENKLERI = {
  start: 0x2be36b,
  park_giris: 0x3ba7ff,
  park: 0x3ba7ff,
};

function noktaRengi(ad) {
  if (NOKTA_RENKLERI[ad]) return NOKTA_RENKLERI[ad];
  if (ad && ad.startsWith('gorev_')) {
    const n = parseInt(ad.split('_')[1], 10) || 1;
    return new THREE.Color().setHSL(((n - 1) * 47 % 360) / 360, 0.85, 0.6).getHex();
  }
  return 0xffffff;
}

function comboMarkerlariniTemizle() {
  while (comboMarkerGroup.children.length) {
    const m = comboMarkerGroup.children.pop();
    comboMarkerGroup.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }
}

function comboCiz(noktalar) {
  comboMarkerlariniTemizle();
  noktalar.filter(p => p.name !== 'datum').forEach(p => {
    const { x, z } = project(p.lat, p.lon);
    const geometry = new THREE.SphereGeometry(pointRadius * 1.8, 14, 12);
    const material = new THREE.MeshStandardMaterial({ color: noktaRengi(p.name), roughness: 0.35, metalness: 0.05 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, pointRadius * 0.15, z);
    mesh.userData.nokta = p;
    comboMarkerGroup.add(mesh);
  });
}

function noktaSatiriOlustur(p) {
  const row = document.createElement('div');
  row.className = 'pointRow';
  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = `#${new THREE.Color(noktaRengi(p.name)).getHexString()}`;
  const label = document.createElement('span');
  label.className = 'rname';
  label.textContent = p.description ? `${p.name} — ${p.description}` : p.name;
  row.append(swatch, label);
  row.addEventListener('click', () => noktaSec(p, row));
  return row;
}

function noktaSec(p, row) {
  pointListEl.querySelectorAll('.pointRow.selected').forEach(r => r.classList.remove('selected'));
  if (row) row.classList.add('selected');

  comboMarkerGroup.children.forEach(m => {
    m.scale.setScalar(m.userData.nokta === p ? 1.6 : 1);
  });

  const { x, z } = project(p.lat, p.lon);
  controls.target.set(x, 0, z);
  controls.update();

  pointInfoEl.innerHTML = '';
  const baslik = document.createElement('div');
  baslik.className = 'pointInfoBaslik';
  baslik.textContent = p.description ? `${p.name} — ${p.description}` : p.name;
  const koordlar = document.createElement('div');
  koordlar.className = 'pointInfoKoordlar';
  const parcalar = [`lat: ${p.lat.toFixed(8)}`, `lon: ${p.lon.toFixed(8)}`];
  if (p.local_x != null) parcalar.push(`x: ${p.local_x}`);
  if (p.local_y != null) parcalar.push(`y: ${p.local_y}`);
  if (p.heading != null) parcalar.push(`heading: ${p.heading}°`);
  koordlar.textContent = parcalar.join(' · ');
  const kopyalaBtn = document.createElement('button');
  kopyalaBtn.textContent = 'Koordinatı Kopyala';
  kopyalaBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(`${p.lat},${p.lon}`).then(() => {
      kopyalaBtn.textContent = 'Kopyalandı ✓';
      setTimeout(() => { kopyalaBtn.textContent = 'Koordinatı Kopyala'; }, 1200);
    });
  });
  pointInfoEl.append(baslik, koordlar, kopyalaBtn);
}

function comboSec(comboAdi) {
  const noktalar = (dayFiles[activeDay] || {})[comboAdi] || [];
  comboCiz(noktalar);
  pointListEl.innerHTML = '';
  noktalar.filter(p => p.name !== 'datum').forEach(p => pointListEl.appendChild(noktaSatiriOlustur(p)));
  pointInfoEl.innerHTML = '';
}

function gunSekmeleriniOlustur() {
  dayTabsEl.innerHTML = '';
  dayNames.forEach(gun => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dayTab';
    btn.textContent = gun;
    btn.classList.toggle('active', gun === activeDay);
    btn.addEventListener('click', () => {
      activeDay = gun;
      gunSekmeleriniOlustur();
      comboSecenekleriniDoldur();
    });
    dayTabsEl.appendChild(btn);
  });
}

function comboSecenekleriniDoldur() {
  comboSelectEl.innerHTML = '';
  const kombinasyonlar = dayFiles[activeDay] || {};
  Object.keys(kombinasyonlar).forEach(ad => {
    const opt = document.createElement('option');
    opt.value = ad;
    opt.textContent = ad;
    comboSelectEl.appendChild(opt);
  });
  if (comboSelectEl.options.length) {
    comboSelectEl.selectedIndex = 0;
    comboSec(comboSelectEl.value);
  } else {
    comboMarkerlariniTemizle();
    pointListEl.innerHTML = '';
    pointInfoEl.innerHTML = '';
  }
}

comboSelectEl.addEventListener('change', () => comboSec(comboSelectEl.value));

if (dayNames.length) {
  gunSekmeleriniOlustur();
  comboSecenekleriniDoldur();
} else {
  daysPanel.style.display = 'none';
}

// ---- Rota Çiz: kullanıcının turuncu ile kendi rotasını çizmesi ----
const ORANGE = new THREE.Color(0xff8c1a);
const drawnPoints = []; // { lat, lon }
let drawMesh = null;
let drawLine = null;
let drawMode = false;

// Nokta Sil: turuncu rotadaki noktalari (tek tek veya coklu) secip
// kaldirmak icin - selectedForDelete drawnPoints icindeki index'leri tutar.
const SELECTED_RED = new THREE.Color(0xff3b3b);
const selectedForDelete = new Set();

function rebuildDrawnRoute() {
  if (drawMesh) {
    scene.remove(drawMesh);
    drawMesh.geometry.dispose();
    drawMesh.material.dispose();
    drawMesh = null;
  }
  if (drawLine) {
    scene.remove(drawLine);
    drawLine.geometry.dispose();
    drawLine.material.dispose();
    drawLine = null;
  }
  if (!drawnPoints.length) return;

  const geometry = new THREE.SphereGeometry(pointRadius * 1.6, 12, 10);
  const material = new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.35, metalness: 0.05 });
  drawMesh = new THREE.InstancedMesh(geometry, material, drawnPoints.length);
  const m = new THREE.Matrix4();
  const positions = [];
  drawnPoints.forEach((p, i) => {
    const { x, z } = project(p.lat, p.lon);
    m.makeTranslation(x, 0, z);
    drawMesh.setMatrixAt(i, m);
    // Nokta Sil modunda secilenler kirmizi gosterilsin diye nokta-basina renk.
    drawMesh.setColorAt(i, selectedForDelete.has(i) ? SELECTED_RED : ORANGE);
    positions.push(x, pointRadius * 0.1, z);
  });
  drawMesh.instanceMatrix.needsUpdate = true;
  if (drawMesh.instanceColor) drawMesh.instanceColor.needsUpdate = true;
  scene.add(drawMesh);

  if (drawnPoints.length > 1) {
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: ORANGE, linewidth: 2 });
    drawLine = new THREE.Line(lineGeom, lineMat);
    scene.add(drawLine);
  }

  updateDrawCount();
}

function updateDrawCount() {
  pointCountEl.textContent = `${points.length} nokta (kilitli) · rota: ${drawnPoints.length}`;
}

const drawBtn = document.getElementById('drawBtn');
drawBtn.addEventListener('click', () => {
  drawMode = !drawMode;
  drawBtn.classList.toggle('active', drawMode);
  if (drawMode) {
    // Diger cizim modlariyla ayni anda karisikliga yol acmasin
    offsideMode = false;
    offsideBtn.classList.remove('active');
    duzCizgiMode = false;
    duzCizgiBtn.classList.remove('active');
    duzCizgiPending = null;
    duzCizgiPendingGuncelle();
    kutuMode = false;
    kutuBtn.classList.remove('active');
    kutuKoseler.length = 0;
    kutuPendingGuncelle();
    deleteMode = false;
    deleteBtn.classList.remove('active');
    addFromRouteMode = false;
    addFromRouteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = drawMode ? 'crosshair' : 'grab';
});

document.getElementById('undoDrawBtn').addEventListener('click', () => {
  drawnPoints.pop();
  selectedForDelete.clear();
  deleteSelectedCountGuncelle();
  rebuildDrawnRoute();
  updateDrawCount();
});

document.getElementById('clearDrawBtn').addEventListener('click', () => {
  drawnPoints.length = 0;
  selectedForDelete.clear();
  deleteSelectedCountGuncelle();
  rebuildDrawnRoute();
  updateDrawCount();
});

document.getElementById('exportBtn').addEventListener('click', () => {
  let csv = 'latitude,longitude\n';
  drawnPoints.forEach(p => {
    csv += `${p.lat.toFixed(8)},${p.lon.toFixed(8)}\n`;
  });
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cizilen_rota.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
});

// ---- Düz Aralık Ekle: 2 tıkla, aradaki düz çizgiyi konum.py'nin
// MIN_ARALIK_M'i (0.5m) ile AYNI siklikta ara noktalarla doldurup
// turuncu rotaya (drawnPoints) ekler. Uzun duz kesimleri tek tek tiklamak
// yerine hizlica cizmek icin. ----
const DUZ_ARALIK_M = 0.5; // konum.py MIN_ARALIK_M ile AYNI tutulmali
let duzCizgiMode = false;
let duzCizgiPending = null; // {lat, lon} - ilk nokta secildi, ikinciyi bekliyor
let duzCizgiPendingMarker = null;

function duzCizgiPendingGuncelle() {
  if (duzCizgiPendingMarker) {
    scene.remove(duzCizgiPendingMarker);
    duzCizgiPendingMarker.geometry.dispose();
    duzCizgiPendingMarker.material.dispose();
    duzCizgiPendingMarker = null;
  }
  if (!duzCizgiPending) return;
  const { x, z } = project(duzCizgiPending.lat, duzCizgiPending.lon);
  const geometry = new THREE.SphereGeometry(pointRadius * 1.6, 12, 10);
  const material = new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.35, metalness: 0.05 });
  duzCizgiPendingMarker = new THREE.Mesh(geometry, material);
  duzCizgiPendingMarker.position.set(x, pointRadius * 0.1, z);
  scene.add(duzCizgiPendingMarker);
}

function duzCizgiEkle(aLat, aLon, bLat, bLon) {
  const a = project(aLat, aLon);
  const b = project(bLat, bLon);
  const mesafe = Math.hypot(b.x - a.x, b.z - a.z);
  const adimSayisi = Math.max(1, Math.round(mesafe / DUZ_ARALIK_M));
  for (let i = 1; i <= adimSayisi; i++) {
    const t = i / adimSayisi;
    drawnPoints.push({ lat: aLat + (bLat - aLat) * t, lon: aLon + (bLon - aLon) * t });
  }
  rebuildDrawnRoute();
}

const duzCizgiBtn = document.getElementById('duzCizgiBtn');
duzCizgiBtn.addEventListener('click', () => {
  duzCizgiMode = !duzCizgiMode;
  duzCizgiBtn.classList.toggle('active', duzCizgiMode);
  duzCizgiPending = null;
  duzCizgiPendingGuncelle();
  if (duzCizgiMode) {
    drawMode = false; drawBtn.classList.remove('active');
    offsideMode = false; offsideBtn.classList.remove('active');
    kutuMode = false; kutuBtn.classList.remove('active');
    kutuKoseler.length = 0; kutuPendingGuncelle();
    deleteMode = false; deleteBtn.classList.remove('active');
    addFromRouteMode = false; addFromRouteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = duzCizgiMode ? 'crosshair' : 'grab';
});

// ---- Kutu Orta Noktası Ekle: seridin iki kenarini (parkurun sinir
// noktalarini) bir DORTGENE alacak 4 KOSEYI SIRAYLA tikla; dortgenin icine
// giren TUM parkur (points/trackPoints) noktalarinin lat/lon ORTALAMASI
// otomatik hesaplanip Rota Çiz'e eklenir. Amac: seridin TAM ORTASINI goz
// kararıyla bulmaya calismak yerine, iki kenari dortgene alip kesin
// ortalamayi almak - 4 kose (eksene sabit dikdortgen degil) sayesinde
// diyagonal/donuk seritlerde de gereksiz alan yakalamadan tam sarabilirsin. ----
const KUTU_RENK = new THREE.Color(0x3ba7ff);
// Kose koordinatlarina TAM tiklamak zor (acili 3D kamera); sinirin hemen
// disinda kalan noktalar da yakalansin diye pay birakiyoruz. LANE_WIDTH_M
// (2.90) 'dan belirgin kucuk tutulmali, yoksa komsu seridi de yakalar.
const KUTU_KENAR_PAYI_M = 1.0;
let kutuMode = false;
const kutuKoseler = []; // {x, z} LOKAL projeksiyon - simdiye kadar tiklanan koseler (en fazla 4)
const kutuKoseMarkerlari = [];

function kutuPendingGuncelle() {
  while (kutuKoseMarkerlari.length) {
    const m = kutuKoseMarkerlari.pop();
    scene.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }
  kutuKoseler.forEach(kose => {
    const geometry = new THREE.SphereGeometry(pointRadius * 1.4, 12, 10);
    const material = new THREE.MeshStandardMaterial({ color: KUTU_RENK, roughness: 0.35, metalness: 0.05 });
    const marker = new THREE.Mesh(geometry, material);
    marker.position.set(kose.x, pointRadius * 0.1, kose.z);
    scene.add(marker);
    kutuKoseMarkerlari.push(marker);
  });
}

// Standart "ray casting" nokta-cokgen-icinde testi (kose sayisi 3+ olabilir).
function noktaCokgenIcinde(px, pz, koseler) {
  let icinde = false;
  for (let i = 0, j = koseler.length - 1; i < koseler.length; j = i++) {
    const xi = koseler[i].x, zi = koseler[i].z;
    const xj = koseler[j].x, zj = koseler[j].z;
    const kesisir = ((zi > pz) !== (zj > pz)) &&
      (px < (xj - xi) * (pz - zi) / (zj - zi) + xi);
    if (kesisir) icinde = !icinde;
  }
  return icinde;
}

function noktaSegmenteUzaklik(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const uzunlukKare = dx * dx + dz * dz;
  let t = uzunlukKare > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / uzunlukKare : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

// Tam kose koordinatina tiklamak zor (acili 3D kamera) - bu yuzden sinirin
// hemen disinda kalan (PAY kadar) noktalari da "icerde" sayiyoruz.
function noktaCokgenYakininda(px, pz, koseler, pay) {
  if (noktaCokgenIcinde(px, pz, koseler)) return true;
  for (let i = 0, j = koseler.length - 1; i < koseler.length; j = i++) {
    if (noktaSegmenteUzaklik(px, pz, koseler[j].x, koseler[j].z, koseler[i].x, koseler[i].z) <= pay) {
      return true;
    }
  }
  return false;
}

function kutuTamamla(koseler) {
  const kose3d = koseler.map(k => new THREE.Vector3(k.x, pointRadius * 0.05, k.z));
  kose3d.push(kose3d[0]); // kapat
  const outline = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(kose3d),
    new THREE.LineBasicMaterial({ color: KUTU_RENK, linewidth: 2 })
  );
  scene.add(outline);

  // Dortgenin YAKININDAKI PIST noktalarini topla (konuma gore - CSV
  // SIRASINA GORE DEGIL). ONCEKI YONTEM (indeks sirasina gore "kollara"
  // ayirma) CSV'deki nokta sirasi kesintili/duzensiz oldugunda basarisiz
  // oluyordu: "en uzun 2 indeks-kolu" secimi bazen ayni kenarin sadece
  // YOGUN bir parcasini secip geri kalanini atiyordu (kisa rotanin sebebi
  // buydu). Bunun yerine artik SENIN CIZDIGIN DORTGENIN KENDI UZUN
  // KENARLARINI referans alip noktalari ona gore siniflandiriyoruz -
  // veri sirasindan tamamen bagimsiz, cizilen sekle bagli.
  const yakinNoktalar = [];
  points.forEach(p => {
    const { x, z } = project(p.lat, p.lon);
    if (noktaCokgenYakininda(x, z, koseler, KUTU_KENAR_PAYI_M)) {
      yakinNoktalar.push({ x, z, lat: p.lat, lon: p.lon });
    }
  });

  if (yakinNoktalar.length === 0) {
    alert('Dortgenin icinde parkur noktasi bulunamadi - daha genis bir alan cizmeyi dene.');
    return;
  }

  // Dortgenin 4 kenarindan hangi KARSILIKLI ikilisi daha UZUN (seridin iki
  // kenarini temsil eden "uzun" kenarlar) tespit et; diger ikili "kisa
  // uclar" (seridi enine kesen) sayilir.
  const uzaklikKose = (a, b) => Math.hypot(koseler[b].x - koseler[a].x, koseler[b].z - koseler[a].z);
  const cift1 = uzaklikKose(0, 1) + uzaklikKose(2, 3);
  const cift2 = uzaklikKose(1, 2) + uzaklikKose(3, 0);
  // kenarB, kenarA ile AYNI yonde gitsin diye ters cevrilerek seciliyor
  // (perimetre 0->1->2->3->0 yurudugunde karsilikli kenarlar ters yonlu olur).
  const kenarA = cift1 >= cift2 ? [koseler[0], koseler[1]] : [koseler[1], koseler[2]];
  const kenarB = cift1 >= cift2 ? [koseler[3], koseler[2]] : [koseler[0], koseler[3]];

  const projeksiyonT = (p, kenar) => {
    const dx = kenar[1].x - kenar[0].x, dz = kenar[1].z - kenar[0].z;
    const uzunlukKare = dx * dx + dz * dz;
    if (uzunlukKare < 1e-9) return 0;
    return ((p.x - kenar[0].x) * dx + (p.z - kenar[0].z) * dz) / uzunlukKare;
  };

  const grupA = [], grupB = [];
  yakinNoktalar.forEach(p => {
    const dA = noktaSegmenteUzaklik(p.x, p.z, kenarA[0].x, kenarA[0].z, kenarA[1].x, kenarA[1].z);
    const dB = noktaSegmenteUzaklik(p.x, p.z, kenarB[0].x, kenarB[0].z, kenarB[1].x, kenarB[1].z);
    (dA <= dB ? grupA : grupB).push(p);
  });

  let yeniNoktalar;
  if (grupA.length === 0 || grupB.length === 0) {
    // Sadece tek kenar yakalandi - ikinci kenar yoksa ortalamak anlamsiz,
    // dogrudan bu kenari (dortgen boyunca sirali) izle.
    const tekGrup = grupA.length ? grupA : grupB;
    const tekKenar = grupA.length ? kenarA : kenarB;
    tekGrup.sort((p1, p2) => projeksiyonT(p1, tekKenar) - projeksiyonT(p2, tekKenar));
    yeniNoktalar = tekGrup.map(p => ({ lat: p.lat, lon: p.lon }));
  } else {
    grupA.sort((p1, p2) => projeksiyonT(p1, kenarA) - projeksiyonT(p2, kenarA));
    grupB.sort((p1, p2) => projeksiyonT(p1, kenarB) - projeksiyonT(p2, kenarB));
    const N = Math.max(grupA.length, grupB.length);
    yeniNoktalar = [];
    for (let i = 0; i < N; i++) {
      const a = grupA[Math.round(i * (grupA.length - 1) / Math.max(N - 1, 1))];
      const b = grupB[Math.round(i * (grupB.length - 1) / Math.max(N - 1, 1))];
      yeniNoktalar.push({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });
    }
  }

  // Rota zaten bir yerden geliyorsa (onceki noktalara), yeni dilimleri o
  // ucdan devam edecek yonde ekle - rota tersten baglanip karismasin.
  if (drawnPoints.length > 0) {
    const son = drawnPoints[drawnPoints.length - 1];
    const sonProj = project(son.lat, son.lon);
    const ilkYeni = project(yeniNoktalar[0].lat, yeniNoktalar[0].lon);
    const sonYeni = project(yeniNoktalar[yeniNoktalar.length - 1].lat, yeniNoktalar[yeniNoktalar.length - 1].lon);
    const ilkeUzaklik = Math.hypot(ilkYeni.x - sonProj.x, ilkYeni.z - sonProj.z);
    const sonaUzaklik = Math.hypot(sonYeni.x - sonProj.x, sonYeni.z - sonProj.z);
    if (sonaUzaklik < ilkeUzaklik) yeniNoktalar.reverse();
  }

  yeniNoktalar.forEach(p => drawnPoints.push(p));
  rebuildDrawnRoute();
}

const kutuBtn = document.getElementById('kutuBtn');
kutuBtn.addEventListener('click', () => {
  kutuMode = !kutuMode;
  kutuBtn.classList.toggle('active', kutuMode);
  kutuKoseler.length = 0;
  kutuPendingGuncelle();
  if (kutuMode) {
    drawMode = false; drawBtn.classList.remove('active');
    offsideMode = false; offsideBtn.classList.remove('active');
    duzCizgiMode = false; duzCizgiBtn.classList.remove('active');
    duzCizgiPending = null; duzCizgiPendingGuncelle();
    deleteMode = false; deleteBtn.classList.remove('active');
    addFromRouteMode = false; addFromRouteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = kutuMode ? 'crosshair' : 'grab';
});

// ---- Ofsayt Çizgisi Çiz: 2 tıkla bir kırmızı çizgi segmenti ekle ----
// (birden fazla ayrı çizgi eklenebilir; her biri kendi 2 noktasindan olusur)
const offsideSegments = []; // [{a:{lat,lon}, b:{lat,lon}}, ...]
let offsidePending = null;  // {lat,lon} - ilk tik atildi, ikinciyi bekliyor
let offsideMode = false;
let offsideGroup = null;
let offsidePendingMarker = null;

function rebuildOffsideDrawing() {
  if (offsideGroup) {
    scene.remove(offsideGroup);
    offsideGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    offsideGroup = null;
  }
  if (offsidePendingMarker) {
    scene.remove(offsidePendingMarker);
    offsidePendingMarker.geometry.dispose();
    offsidePendingMarker.material.dispose();
    offsidePendingMarker = null;
  }
  offsideGroup = new THREE.Group();
  offsideSegments.forEach(seg => {
    offsideGroup.add(cizgiSegmentiOlustur(seg.a.lat, seg.a.lon, seg.b.lat, seg.b.lon, RED));
  });
  scene.add(offsideGroup);

  if (offsidePending) {
    const { x, z } = project(offsidePending.lat, offsidePending.lon);
    const geometry = new THREE.SphereGeometry(pointRadius * 1.6, 12, 10);
    const material = new THREE.MeshStandardMaterial({ color: RED, roughness: 0.35, metalness: 0.05 });
    offsidePendingMarker = new THREE.Mesh(geometry, material);
    offsidePendingMarker.position.set(x, pointRadius * 0.1, z);
    scene.add(offsidePendingMarker);
  }

  updateOffsideCount();
}

function updateOffsideCount() {
  const bekleyen = offsidePending ? ' · 1. nokta seçildi, 2.yi tıkla' : '';
  offsideCountEl.textContent = `${offsideSegments.length} çizgi${bekleyen}`;
}

const offsideBtn = document.getElementById('offsideBtn');
const offsideCountEl = document.createElement('span');
offsideCountEl.id = 'offsideCount';
offsideCountEl.style.fontSize = '12px';
offsideCountEl.style.color = '#ff8080';
offsideBtn.insertAdjacentElement('afterend', offsideCountEl);

offsideBtn.addEventListener('click', () => {
  offsideMode = !offsideMode;
  offsideBtn.classList.toggle('active', offsideMode);
  if (offsideMode) {
    // Diger cizim modlariyla ayni anda karisikliga yol acmasin
    drawMode = false;
    drawBtn.classList.remove('active');
    duzCizgiMode = false;
    duzCizgiBtn.classList.remove('active');
    duzCizgiPending = null;
    duzCizgiPendingGuncelle();
    kutuMode = false;
    kutuBtn.classList.remove('active');
    kutuKoseler.length = 0;
    kutuPendingGuncelle();
    deleteMode = false;
    deleteBtn.classList.remove('active');
    addFromRouteMode = false;
    addFromRouteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = offsideMode ? 'crosshair' : 'grab';
});

document.getElementById('undoOffsideBtn').addEventListener('click', () => {
  if (offsidePending) {
    offsidePending = null;
  } else {
    offsideSegments.pop();
  }
  rebuildOffsideDrawing();
});

document.getElementById('clearOffsideBtn').addEventListener('click', () => {
  offsideSegments.length = 0;
  offsidePending = null;
  rebuildOffsideDrawing();
});

document.getElementById('exportOffsideBtn').addEventListener('click', () => {
  let csv = 'latitude,longitude\n';
  offsideSegments.forEach(seg => {
    csv += `${seg.a.lat.toFixed(8)},${seg.a.lon.toFixed(8)}\n`;
    csv += `${seg.b.lat.toFixed(8)},${seg.b.lon.toFixed(8)}\n`;
  });
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = '--cizgi--ofsayt.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
});

// ---- Nokta Sil: turuncu (Rota Çiz) rotasindaki noktalara TIKLAYARAK
// secip (kirmiziya boyanir), "Seçilenleri Sil" ile HEPSINI BIRDEN
// kaldirmak icin. Tek nokta secip silmek de (1 secip butona basmak) ayni
// mekanizma - ayri bir "tek sil" modu YOK, ikisi de bu akistan gecer. ----
let deleteMode = false;
const deleteBtn = document.getElementById('deleteBtn');
const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');

function deleteSelectedCountGuncelle() {
  deleteSelectedBtn.textContent = `Seçilenleri Sil (${selectedForDelete.size})`;
}

deleteBtn.addEventListener('click', () => {
  deleteMode = !deleteMode;
  deleteBtn.classList.toggle('active', deleteMode);
  if (deleteMode) {
    drawMode = false; drawBtn.classList.remove('active');
    offsideMode = false; offsideBtn.classList.remove('active');
    duzCizgiMode = false; duzCizgiBtn.classList.remove('active');
    duzCizgiPending = null; duzCizgiPendingGuncelle();
    kutuMode = false; kutuBtn.classList.remove('active');
    kutuKoseler.length = 0; kutuPendingGuncelle();
    addFromRouteMode = false; addFromRouteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = deleteMode ? 'crosshair' : 'grab';
});

deleteSelectedBtn.addEventListener('click', () => {
  if (!selectedForDelete.size) return;
  const kalanlar = drawnPoints.filter((_, i) => !selectedForDelete.has(i));
  drawnPoints.length = 0;
  drawnPoints.push(...kalanlar);
  selectedForDelete.clear();
  deleteSelectedCountGuncelle();
  rebuildDrawnRoute();
});

deleteSelectedCountGuncelle();

// ---- Rotadan Nokta Ekle: gorunur bir --rota-- dosyasinin (renkli,
// KILITLI referans) noktalarina tiklayarak o noktayi turuncu rotanin
// SONUNA ekler - baska bir rotadan bu rotaya, tek tek veya art arda
// coklu, nokta tasimanin yolu. ----
let addFromRouteMode = false;
const addFromRouteBtn = document.getElementById('addFromRouteBtn');

addFromRouteBtn.addEventListener('click', () => {
  addFromRouteMode = !addFromRouteMode;
  addFromRouteBtn.classList.toggle('active', addFromRouteMode);
  if (addFromRouteMode) {
    drawMode = false; drawBtn.classList.remove('active');
    offsideMode = false; offsideBtn.classList.remove('active');
    duzCizgiMode = false; duzCizgiBtn.classList.remove('active');
    duzCizgiPending = null; duzCizgiPendingGuncelle();
    kutuMode = false; kutuBtn.classList.remove('active');
    kutuKoseler.length = 0; kutuPendingGuncelle();
    deleteMode = false; deleteBtn.classList.remove('active');
  }
  renderer.domElement.style.cursor = addFromRouteMode ? 'crosshair' : 'grab';
});

// ---- fare etkileşimi: sadece Rota Çiz modunda, boş yere tıklayınca nokta ekle ----
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hitPoint = new THREE.Vector3();
let downPos = null;

function setPointerFromEvent(e) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

// ---- Genel Nokta Bilgisi: HICBIR cizim/silme/ekleme modu ACIK DEGILKEN
// (varsayilan durum), turuncu cizilen rotadaki YA DA yandaki listeden
// yuklu (gorunur) herhangi bir --rota-- dosyasindaki bir noktaya tiklayinca
// koordinatlarini gosterir ve "Bu Noktayı Sil" ile DOGRUDAN o rotadan
// kaldirmayi saglar (turuncu rotaysa drawnPoints'ten, yuklu bir --rota--
// dosyasiysa o dosyanin bellekteki noktalarindan - "Rotayı CSV İndir" /
// "Rotalar" panelindeki sayaç ANINDA guncellenir). ----
const genelNoktaPanel = document.getElementById('genelNoktaPanel');
const genelNoktaBaslikEl = document.getElementById('genelNoktaBaslik');
const genelNoktaKoordlarEl = document.getElementById('genelNoktaKoordlar');
const genelNoktaKopyalaBtn = document.getElementById('genelNoktaKopyalaBtn');
const genelNoktaSilBtn = document.getElementById('genelNoktaSilBtn');

function genelNoktaPanelGizle() {
  genelNoktaPanel.style.display = 'none';
}

function genelNoktaPanelGoster(baslik, lat, lon, silCallback) {
  genelNoktaBaslikEl.textContent = baslik;
  genelNoktaKoordlarEl.textContent = `lat: ${lat.toFixed(8)} · lon: ${lon.toFixed(8)}`;
  genelNoktaKopyalaBtn.onclick = () => {
    navigator.clipboard.writeText(`${lat},${lon}`).then(() => {
      genelNoktaKopyalaBtn.textContent = 'Kopyalandı ✓';
      setTimeout(() => { genelNoktaKopyalaBtn.textContent = 'Koordinatı Kopyala'; }, 1200);
    });
  };
  genelNoktaSilBtn.onclick = () => {
    silCallback();
    genelNoktaPanelGizle();
  };
  genelNoktaPanel.style.display = 'block';
}

function genelNoktaTiklamasiDene() {
  const hedefler = [];
  if (drawMesh) hedefler.push(drawMesh);
  routeMeshes.forEach(m => { if (m.visible) hedefler.push(m); });
  if (!hedefler.length) return false;

  const isabet = raycaster.intersectObjects(hedefler);
  if (!isabet.length || isabet[0].instanceId == null) return false;

  const mesh = isabet[0].object;
  const idx = isabet[0].instanceId;

  if (mesh === drawMesh) {
    const p = drawnPoints[idx];
    if (!p) return false;
    genelNoktaPanelGoster('Rota Çiz noktası', p.lat, p.lon, () => {
      drawnPoints.splice(idx, 1);
      selectedForDelete.clear();
      deleteSelectedCountGuncelle();
      rebuildDrawnRoute();
    });
    return true;
  }

  const meshIdx = routeMeshes.indexOf(mesh);
  if (meshIdx === -1) return false;
  const [routeName, pts] = routeEntries[meshIdx];
  const p = pts[idx];
  if (!p) return false;
  genelNoktaPanelGoster(routeName, p[0], p[1], () => {
    pts.splice(idx, 1);
    rebuildRouteAt(meshIdx);
  });
  return true;
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  downPos = { x: e.clientX, y: e.clientY };
});

window.addEventListener('pointerup', (e) => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved >= 4) return;

  if (!drawMode && !offsideMode && !duzCizgiMode && !kutuMode && !deleteMode && !addFromRouteMode) {
    // Varsayilan durum: cizim/silme/ekleme modu yok - tiklanan nokta varsa
    // bilgi panelini goster, yoksa (bos yer/kamera surukleme) paneli gizle.
    setPointerFromEvent(e);
    raycaster.setFromCamera(pointer, camera);
    if (!genelNoktaTiklamasiDene()) genelNoktaPanelGizle();
    return;
  }
  genelNoktaPanelGizle();

  setPointerFromEvent(e);
  raycaster.setFromCamera(pointer, camera);

  // Nokta Sil / Rotadan Nokta Ekle: zemine degil, NOKTALARA (InstancedMesh)
  // tiklaniyor - digerleri gibi bos yer tiklamasi degil.
  if (deleteMode) {
    if (!drawMesh) return;
    const isabet = raycaster.intersectObject(drawMesh);
    if (!isabet.length || isabet[0].instanceId == null) return;
    const idx = isabet[0].instanceId;
    if (selectedForDelete.has(idx)) selectedForDelete.delete(idx);
    else selectedForDelete.add(idx);
    deleteSelectedCountGuncelle();
    rebuildDrawnRoute();
    return;
  }
  if (addFromRouteMode) {
    const gorunurMesh = routeMeshes.filter(m => m.visible);
    const isabet = raycaster.intersectObjects(gorunurMesh);
    if (!isabet.length || isabet[0].instanceId == null) return;
    const meshIdx = routeMeshes.indexOf(isabet[0].object);
    const [, pts] = routeEntries[meshIdx];
    const [lat, lon] = pts[isabet[0].instanceId];
    drawnPoints.push({ lat, lon });
    rebuildDrawnRoute();
    return;
  }

  if (!raycaster.ray.intersectPlane(groundPlane, hitPoint)) return;
  const ll = unproject(hitPoint.x, hitPoint.z);

  if (drawMode) {
    drawnPoints.push(ll);
    rebuildDrawnRoute();
  } else if (offsideMode) {
    if (!offsidePending) {
      offsidePending = ll;
    } else {
      offsideSegments.push({ a: offsidePending, b: ll });
      offsidePending = null;
    }
    rebuildOffsideDrawing();
  } else if (duzCizgiMode) {
    if (!duzCizgiPending) {
      duzCizgiPending = ll;
      duzCizgiPendingGuncelle();
    } else {
      duzCizgiEkle(duzCizgiPending.lat, duzCizgiPending.lon, ll.lat, ll.lon);
      duzCizgiPending = null;
      duzCizgiPendingGuncelle();
    }
  } else if (kutuMode) {
    kutuKoseler.push({ x: hitPoint.x, z: hitPoint.z });
    kutuPendingGuncelle();
    if (kutuKoseler.length >= 4) {
      kutuTamamla(kutuKoseler.slice());
      kutuKoseler.length = 0;
      kutuPendingGuncelle();
    }
  }
});

document.getElementById('fitBtn').addEventListener('click', () => {
  camera.position.set(0, bounds.diagonal * 0.55, bounds.diagonal * 0.55);
  controls.target.set(0, 0, 0);
  controls.update();
});

window.addEventListener('resize', () => {
  camera.aspect = container.clientWidth / container.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(container.clientWidth, container.clientHeight);
});

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();
