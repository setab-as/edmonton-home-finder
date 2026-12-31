import { Map, NavigationControl, Popup } from './vendor/maplibre/maplibre-gl.mjs';
import { FACTORS, homesInBudget, matchScore, rank, step } from './score.js';

const BASEMAP = 'https://tiles.openfreemap.org/styles/positron';
const VALUE = {
  colours: ['#c49bcd', '#a870b4', '#874695', '#64266f', '#3f0d4a'],
  edges: [400e3, 500e3, 600e3, 800e3],
  labels: ['Under $400K', '$400K', '$500K', '$600K', '$800K and up'],
};
const MATCH = {
  colours: ['#8fc2a6', '#63a586', '#3a8465', '#196246', '#063f2a'],
  edges: [40, 55, 70, 85],
  labels: ['Under 40', '40', '55', '70', '85 to 100'],
};
const OUT = '#d9e0e3';
const OTHER = '#aebbc2';
const PICKED = '#f0a500';
const PLACE = '#1f7fc4';
const IMPORTANCE = ['Ignore', 'Nice to have', 'Important', 'Essential'];
const BUDGET = { min: 100e3, max: 1200e3, step: 50e3 };

const $ = (id) => document.getElementById(id);
const money = (n) => '$' + Math.round(n).toLocaleString('en-CA');
const metres = (n) => (n < 1000 ? `${Math.round(n / 10) * 10} m` : `${(n / 1000).toFixed(1)} km`);
const plural = (n, word) => `${n.toLocaleString('en-CA')} ${word}${n === 1 ? '' : 's'}`;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const state = {
  mode: 'value',
  budget: [BUDGET.min, BUDGET.max],
  weights: Object.fromEntries(FACTORS.map((f) => [f.key, 0])),
  picked: null,
};
// The top of the budget scale means "no upper limit".
const budget = () => [state.budget[0] === BUDGET.min ? 0 : state.budget[0],
  state.budget[1] === BUDGET.max ? Infinity : state.budget[1]];
const anyWeight = () => Object.values(state.weights).some(Boolean);

let map, area, homes = [], places = [], popup;
const byId = new globalThis.Map();
const painted = new globalThis.Map();

// ---------- colouring ----------

// Every building in a condo complex shows the homes listed at its main building.
const wholeOf = (place) => (place?.kind === 'part' ? byId.get(place.of) : place);

function colourOf(building) {
  const place = wholeOf(building);
  if (place.id === state.picked) return PICKED;
  if (place.kind === 'none') return OUT;
  if (place.kind !== 'home') return OTHER;
  if (!homesInBudget(place, budget())) return OUT;
  if (state.mode === 'value') return VALUE.colours[step(place.value, VALUE.edges)];
  const score = matchScore(place, state.weights);
  return score == null ? OUT : MATCH.colours[step(score, MATCH.edges)];
}

function paint() {
  if (!map?.getSource('buildings')) return;
  for (const place of places) {
    const colour = colourOf(place);
    if (painted.get(place.id) === colour) continue;
    painted.set(place.id, colour);
    map.setFeatureState({ source: place.source, id: place.id }, { colour });
  }
  for (const key of ['transit', 'bike', 'playground', 'school']) {
    const visibility = state.weights[key] ? 'visible' : 'none';
    for (const layer of [`near-${key}`, `near-${key}-name`]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', visibility);
    }
  }
}

// ---------- panel ----------

function drawBudget() {
  const [low, high] = state.budget;
  const top = high === BUDGET.max;
  $('budget-range').textContent = low === BUDGET.min && top ? 'Any price'
    : low === BUDGET.min ? `Up to ${money(high)}`
      : top ? `${money(low)} and up` : `${money(low)} to ${money(high)}`;
  const limits = budget();
  const count = homes.reduce((n, h) => n + homesInBudget(h, limits), 0);
  const all = homes.reduce((n, h) => n + h.units, 0);
  $('budget-count').textContent = count === all ? `All ${plural(all, 'home')}`
    : count ? `${count.toLocaleString('en-CA')} of ${plural(all, 'home')}`
      : 'No homes in this range. Widen the budget to see some.';
  for (const bar of $('histogram').children) {
    const from = Number(bar.dataset.from);
    const inside = from >= low && from < high;
    bar.style.background = !inside ? OUT
      : state.mode === 'value' ? VALUE.colours[step(from, VALUE.edges)] : '#7b8d97';
  }
}

function drawLegend() {
  const scale = state.mode === 'value' ? VALUE : MATCH;
  const ramp = el('div', { className: 'ramp' }, ...scale.colours.map((colour, i) => {
    const swatch = el('i');
    swatch.style.background = colour;
    return el('div', {}, swatch, scale.labels[i]);
  }));
  const rows = [[OUT, 'Outside your budget, or no assessment here'], [OTHER, 'Rental building or business']];
  const drawn = FACTORS.filter((f) => f.key !== 'park' && state.weights[f.key]).map((f) => f.label.toLowerCase());
  if (drawn.length) rows.push([PLACE, `On the map: ${drawn.join(', ')}`]);
  const keys = rows.map(([colour, text]) => {
      const swatch = el('i');
      swatch.style.background = colour;
      return el('div', { className: 'key' }, swatch, text);
    });
  $('legend').replaceChildren(ramp, ...keys);
}

function drawBest() {
  const ready = anyWeight();
  const limits = budget();
  const top = ready ? rank(homes.filter((h) => homesInBudget(h, limits)), state.weights).slice(0, 6) : [];
  $('best-empty').hidden = top.length > 0;
  $('best-empty').textContent = ready ? 'No homes in your budget. Widen it to see matches.'
    : 'Move a slider above to rank the homes in your budget.';
  $('best').replaceChildren(...top.map(({ home, score }) => {
    const button = el('button', { type: 'button' },
      el('strong', { textContent: home.address }),
      el('span', { className: 'num', textContent: `${Math.round(score)} / 100` }),
      el('small', { textContent: home.units > 1
        ? `${plural(home.units, 'home')}, typically ${money(home.value)}` : money(home.value) }));
    button.onclick = () => pick(home, true);
    return el('li', {}, button);
  }));
}

function refresh() {
  document.querySelector(`[name=mode][value=${state.mode}]`).checked = true;
  drawBudget();
  drawLegend();
  drawBest();
  paint();
}

// Dragging fires faster than the screen redraws; do the work once per frame.
let queued = false;
function refreshSoon() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; refresh(); });
}

function buildPanel() {
  $('area-name').textContent = area.name;
  document.title = `Edmonton home finder: ${area.name}`;
  $('intro').textContent = 'Set a budget, then say what you want close by. Select any building for its details.';
  $('source').append('Data from ',
    el('a', { href: 'https://data.edmonton.ca', textContent: 'City of Edmonton Open Data' }),
    `, downloaded ${new Date(area.built + 'T12:00').toLocaleDateString('en-CA', { dateStyle: 'long' })}.`);

  const prices = homes.flatMap((h) => h.prices);
  const bins = [];
  for (let from = BUDGET.min; from < BUDGET.max; from += BUDGET.step) {
    const last = from + BUDGET.step >= BUDGET.max;
    bins.push([from, prices.filter((p) => p >= from && (last || p < from + BUDGET.step)).length]);
  }
  const tallest = Math.max(...bins.map(([, n]) => n));
  $('histogram').append(...bins.map(([from, n]) => {
    const bar = el('i');
    bar.dataset.from = from;
    bar.style.height = `${(100 * n) / tallest}%`;
    return bar;
  }));

  const low = $('budget-low'), high = $('budget-high');
  for (const input of [low, high]) Object.assign(input, BUDGET);
  low.value = BUDGET.min;
  high.value = BUDGET.max;
  const moved = (input) => () => {
    // Handles stop one step apart instead of crossing.
    if (input === low) low.value = Math.min(low.value, high.value - BUDGET.step);
    else high.value = Math.max(high.value, Number(low.value) + BUDGET.step);
    state.budget = [Number(low.value), Number(high.value)];
    for (const i of [low, high]) i.setAttribute('aria-valuetext', money(i.value));
    refreshSoon();
  };
  low.oninput = moved(low);
  high.oninput = moved(high);

  $('factors').append(...FACTORS.map(({ key, label }) => {
    const input = el('input', { type: 'range', min: 0, max: 3, step: 1, value: 0, id: `want-${key}` });
    const said = el('output', { textContent: IMPORTANCE[0] });
    input.oninput = () => {
      state.weights[key] = Number(input.value);
      said.textContent = IMPORTANCE[input.value];
      input.setAttribute('aria-valuetext', IMPORTANCE[input.value]);
      state.mode = anyWeight() ? 'match' : 'value';
      refreshSoon();
    };
    input.setAttribute('aria-valuetext', IMPORTANCE[0]);
    return el('div', { className: 'factor' }, el('label', { htmlFor: input.id, textContent: label }), input, said);
  }));

  for (const radio of document.querySelectorAll('[name=mode]')) {
    radio.onchange = () => { state.mode = radio.value; refresh(); };
  }
}

// ---------- details ----------

function headline(place) {
  if (place.kind === 'none') return 'No assessment on this building';
  if (place.kind !== 'home') return `${money(place.total)} in total`;
  if (place.units === 1) return money(place.value);
  return place.low === place.high ? `${money(place.low)} each` : `${money(place.low)} to ${money(place.high)}`;
}

function details(place) {
  const box = el('div', { className: 'home' });
  if (place.kind === 'none') {
    box.append(el('h3', { textContent: headline(place) }), el('p', {
      textContent: 'It may be a garage, a school, or part of a property the City lists at another spot.' }));
    return box;
  }
  const more = place.addresses > 1 ? ` and ${plural(place.addresses - 1, 'other address')}`.replace('addresss', 'addresses') : '';
  const facts = [];
  if (place.kind === 'home' && place.units > 1) facts.push(plural(place.units, 'home')
    + (place.buildings ? ` in ${place.buildings} buildings` : ''), `typically ${money(place.value)}`);
  if (place.kind === 'rental') facts.push('Rental building');
  if (place.kind === 'business') facts.push('Business property');
  if (place.year) facts.push(`built ${place.year}`);
  if (place.lot) facts.push(`${Math.round(place.lot).toLocaleString('en-CA')} m² lot`);
  const line = facts.join(', ');
  box.append(el('h3', { textContent: place.address + more }),
    el('p', { className: 'price num', textContent: headline(place) }),
    el('p', { textContent: line.charAt(0).toUpperCase() + line.slice(1) }));
  if (place.kind === 'home') {
    const score = matchScore(place, state.weights);
    if (score != null) box.append(el('p', { textContent: `Match: ${Math.round(score)} out of 100` }));
    box.append(el('table', {}, ...FACTORS.map(({ key, one }) => {
      const name = el('th', { scope: 'row', textContent: one });
      if (place[`${key}_name`]) name.append(el('small', { textContent: place[`${key}_name`] }));
      return el('tr', {}, name,
        el('td', { className: 'num', textContent: place[key] == null ? 'None nearby' : metres(place[key]) }));
    })));
  }
  return box;
}

function pick(building, fly = false) {
  const place = wholeOf(building);
  popup?.remove();
  state.picked = place.id;
  popup = new Popup({ maxWidth: '18rem', offset: 12 })
    .setLngLat(building.at).setDOMContent(details(place)).addTo(map);
  const mine = popup;
  popup.on('close', () => { if (popup === mine) { state.picked = null; popup = null; paint(); } });
  if (fly) map.flyTo({ center: place.at, zoom: 17, pitch: 55 });
  paint();
}

// ---------- map ----------

function middle(geometry) {
  if (geometry.type === 'Point') return geometry.coordinates;
  const ring = geometry.coordinates[0];
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

async function basemap() {
  try {
    const response = await fetch(BASEMAP);
    if (!response.ok) throw new Error(response.status);
    const style = await response.json();
    style.layers = style.layers.filter((l) => l.id !== 'building');
    return style;
  } catch (error) {
    console.warn('Basemap unavailable, showing homes only.', error);
    return { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#edf2f4' } }] };
  }
}

function addLayers() {
  const firstLabel = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  const canLabel = Boolean(map.getStyle().glyphs);
  const colour = ['to-color', ['coalesce', ['feature-state', 'colour'], OUT]];

  map.addSource('boundary', { type: 'geojson', data: area.boundary });
  map.addSource('buildings', { type: 'geojson', data: area.buildings,
    attribution: '<a href="https://data.edmonton.ca">City of Edmonton Open Data</a>' });
  map.addSource('markers', { type: 'geojson', data: area.markers });
  map.addSource('places', { type: 'geojson', data: area.places });

  map.addLayer({ id: 'boundary', type: 'line', source: 'boundary',
    paint: { 'line-color': '#1b2a33', 'line-width': 1.5, 'line-dasharray': [3, 2] } }, firstLabel);
  map.addLayer({ id: 'near-bike', type: 'line', source: 'places', filter: ['==', ['get', 'kind'], 'bike'],
    layout: { visibility: 'none' }, paint: { 'line-color': PLACE, 'line-width': 3 } }, firstLabel);
  map.addLayer({ id: 'buildings', type: 'fill-extrusion', source: 'buildings', paint: {
    'fill-extrusion-color': colour, 'fill-extrusion-height': ['max', ['get', 'height'], 2],
    'fill-extrusion-vertical-gradient': true } }, firstLabel);
  map.addLayer({ id: 'markers', type: 'circle', source: 'markers', paint: {
    'circle-color': colour, 'circle-radius': 6, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });

  for (const key of ['transit', 'playground', 'school']) {
    const filter = ['==', ['get', 'kind'], key];
    map.addLayer({ id: `near-${key}`, type: 'circle', source: 'places', filter, layout: { visibility: 'none' }, paint: {
      'circle-color': PLACE, 'circle-radius': key === 'transit' ? 4 : 7,
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    if (canLabel && key !== 'transit') {
      map.addLayer({ id: `near-${key}-name`, type: 'symbol', source: 'places', filter,
        layout: { visibility: 'none', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
          'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.8], 'text-max-width': 9 },
        paint: { 'text-color': '#1b2a33', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    }
  }
}

function listen() {
  const layers = ['markers', 'buildings'];
  const under = (e) => byId.get(map.queryRenderedFeatures(e.point, { layers })[0]?.id);
  map.on('click', (e) => {
    const place = under(e);
    if (place) pick(place);
  });
  if (!matchMedia('(hover: hover)').matches) return;
  const tip = new Popup({ closeButton: false, closeOnClick: false, className: 'tip', offset: 14 });
  map.on('mousemove', (e) => {
    const place = wholeOf(under(e));
    map.getCanvas().style.cursor = place ? 'pointer' : '';
    if (!place || place.kind === 'none' || place.id === state.picked) return tip.remove();
    tip.setLngLat(e.lngLat).setText(`${place.address}: ${headline(place)}`).addTo(map);
  });
  map.on('mouseout', () => tip.remove());
}

async function start() {
  const [data, style] = await Promise.all([
    fetch('data/area.json').then((r) => {
      if (!r.ok) throw new Error(`data/area.json: ${r.status}`);
      return r.json();
    }), basemap()]);
  area = data;
  for (const source of ['buildings', 'markers']) {
    for (const f of area[source].features) {
      const place = { ...f.properties, id: f.id, source, at: middle(f.geometry) };
      places.push(place);
      byId.set(place.id, place);
      delete f.properties.prices; // the map itself never needs these
    }
  }
  homes = places.filter((p) => p.kind === 'home');
  buildPanel();
  refresh();

  const [w, s, e, n] = area.bounds;
  map = new Map({ container: 'map', style, bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 24 },
    maxPitch: 70, canvasContextAttributes: { antialias: true } });
  map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  map.on('load', () => {
    addLayers();
    listen();
    paint();
    // Arrive looking straight down, then tilt to reveal the third dimension.
    map.easeTo({ pitch: 55, bearing: -25, zoom: map.getZoom() + 0.25, duration: 2200 });
  });
}

start().catch((error) => {
  console.error(error);
  $('area-name').textContent = 'The homes did not load';
  $('intro').textContent = 'Run "python scripts/build_data.py", then open this page through a local web server.';
});
