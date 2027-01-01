import { Map, Marker, NavigationControl, Popup } from './vendor/maplibre/maplibre-gl.mjs';
import { ALSO_KNOWN, searchAreas } from './areas.js';
import { BASEMAPS, dress, known, paletteFor, styleUrl } from './basemaps.js';
import { FACTORS, closeness, homesInBudget, matchScore, rank, step } from './score.js';
import { betterThan, buildIndex, find, gap, needsUnit, parseLink, parsePrice, suggest } from './shortlist.js';
import { embedUrl, mapsUrl } from './streetview.js';

// Colours the map needs from us. The rest of the page takes its colours from the top of style.css.
// Each scale runs away from the map's own colour, so the highest band always stands out most.
const THEMES = {
  light: {
    value: ['#c49bcd', '#a870b4', '#874695', '#64266f', '#3f0d4a'],
    match: ['#8fc2a6', '#63a586', '#3a8465', '#196246', '#063f2a'],
    out: '#d9e0e3', other: '#aebbc2', place: '#1f7fc4', bar: '#7b8d97',
    ink: '#1b2a33', halo: '#ffffff',
  },
  dark: {
    value: ['#744c82', '#9563a5', '#b780c8', '#d6a5e4', '#f4d3fb'],
    match: ['#2f6b50', '#3f8b67', '#5cad85', '#8bcfaa', '#c5f0d6'],
    out: '#26323a', other: '#44535c', place: '#5cb3f0', bar: '#7b8d97',
    ink: '#e4ecef', halo: '#131c21',
    // The dark street map is close to black, with names too faint to read, so it is recoloured.
    street: { ground: '#131c21', water: '#1d3848', green: '#18281f', road: '#33434c', name: '#a3b4bd' },
  },
};
const VALUE = {
  edges: [400e3, 500e3, 600e3, 800e3],
  labels: ['Under $400K', '$400K', '$500K', '$600K', '$800K and up'],
};
const MATCH = {
  edges: [40, 55, 70, 85],
  labels: ['Under 40', '40', '55', '70', '85 to 100'],
};
const PICKED = '#f0a500';
const IMPORTANCE = ['Ignore', 'Nice to have', 'Important', 'Essential'];
const STORE = 'edmonton-home-finder:shortlist';
const THEME_STORE = 'edmonton-home-finder:theme'; // index.html reads this too
const BASEMAP_STORE = 'edmonton-home-finder:basemap';
const PHONE = matchMedia('(max-width: 760px)'); // the same width as in style.css
const COVERED = 400; // pixels at the left of the map under the widgets, on wider screens
const AREA_STORE = 'edmonton-home-finder:area';
const FIRST_AREA = 4461; // The Hamptons: opens on a first visit, and where older saved homes are
const BUDGET = { min: 100e3, max: 1200e3, step: 50e3 };

/**
 * Shorthand for finding an element of index.html by its id.
 *
 * @param {string} id The id, without a "#".
 * @returns {?HTMLElement} The element, or null if the page has none with that id.
 */
const $ = (id) => document.getElementById(id);

/**
 * Formats a price, such as 496500 as "$496,500".
 *
 * @param {number} n Dollars.
 * @returns {string} Rounded to the dollar, with thousands separators.
 */
const money = (n) => '$' + Math.round(n).toLocaleString('en-CA');

/**
 * Formats a distance, such as 204 as "200 m" or 1240 as "1.2 km".
 *
 * @param {number} n Metres.
 * @returns {string} Nearest 10 m under a kilometre, otherwise kilometres to one decimal.
 */
const metres = (n) => (n < 1000 ? `${Math.round(n / 10) * 10} m` : `${(n / 1000).toFixed(1)} km`);

/**
 * Writes a count with its word, such as "1 home" or "3 homes".
 *
 * It only adds an "s", so a word like "address" comes out wrong (see `details`).
 *
 * @param {number} n How many.
 * @param {string} word The singular word.
 * @returns {string} The count and the word together.
 */
const plural = (n, word) => `${n.toLocaleString('en-CA')} ${word}${n === 1 ? '' : 's'}`;

/**
 * Creates a page element in one line, with its properties and contents.
 *
 * @example el('p', { className: 'note', textContent: 'Hello' })
 * @param {string} tag HTML tag name.
 * @param {Object} props Properties to set on the element.
 * @param {...(Node|string)} children What to put inside it, in order.
 * @returns {HTMLElement} The element, not yet on the page.
 */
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
  theme: document.documentElement.dataset.theme, // set in index.html, before the page is drawn
  basemap: 'plain', // a key of BASEMAPS
  saved: [], // { area, address, unit, asking, link }, where `area` is a neighbourhood's id
};

/**
 * The budget as real price limits.
 *
 * The two ends of the slider mean "no limit", so they become 0 and Infinity.
 *
 * @returns {[number, number]} Lowest and highest price.
 */
const budget = () => [state.budget[0] === BUDGET.min ? 0 : state.budget[0],
  state.budget[1] === BUDGET.max ? Infinity : state.budget[1]];

/**
 * Whether any "close by" slider is above Ignore.
 *
 * @returns {boolean} True when there is something to score homes on.
 */
const anyWeight = () => Object.values(state.weights).some(Boolean);

/**
 * The map colours that suit the current basemap and theme.
 *
 * @returns {Object} One entry of THEMES.
 */
const look = () => THEMES[paletteFor(state.basemap, state.theme)];

let map, city, area, index, homes = [], places = [], pins = [], popup;
const byId = new globalThis.Map();
const painted = new globalThis.Map();

// ---------- colouring ----------

/**
 * Swaps an extra condo building for the main building that holds the complex's homes.
 *
 * @param {Object|undefined} place Any entry of `places`, or undefined.
 * @returns {Object|undefined} The main building for a "part", otherwise `place` unchanged.
 */
const wholeOf = (place) => (place?.kind === 'part' ? byId.get(place.of) : place);

/**
 * Decides the colour of one building. The first rule that applies wins.
 *
 * To change the colours, edit THEMES at the top of this file, or VALUE and MATCH for the bands. To add a
 * rule, such as highlighting new homes, add an `if` here in the order it should win.
 *
 * @param {Object} building An entry of `places`.
 * @returns {string} A CSS hex colour.
 */
function colourOf(building) {
  const place = wholeOf(building);
  if (place.id === state.picked) return PICKED;
  if (place.kind === 'none') return look().out;
  if (place.kind !== 'home') return look().other;
  if (!homesInBudget(place, budget())) return look().out;
  if (state.mode === 'value') return look().value[step(place.value, VALUE.edges)];
  const score = matchScore(place, state.weights);
  return score == null ? look().out : look().match[step(score, MATCH.edges)];
}

/**
 * Updates the map to match `state`: building colours, and which amenities are shown.
 *
 * Only buildings whose colour changed are sent to MapLibre, which keeps dragging smooth. Does
 * nothing until the map layers exist.
 */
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

/**
 * Redraws the budget section: the price range, the count of homes and the bar colours.
 */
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
    bar.style.background = !inside ? look().out
      : state.mode === 'value' ? look().value[step(from, VALUE.edges)] : look().bar;
  }
}

/**
 * Redraws the colour key for the current mode, plus any amenities drawn on the map.
 *
 * To reword an entry, edit `labels` in VALUE or MATCH, or the `rows` list here.
 */
function drawLegend() {
  const scale = state.mode === 'value' ? VALUE : MATCH;
  const ramp = el('div', { className: 'ramp' }, ...look()[state.mode].map((colour, i) => {
    const swatch = el('i');
    swatch.style.background = colour;
    return el('div', {}, swatch, scale.labels[i]);
  }));
  const rows = [[look().out, 'Outside your budget, or no assessment here'], [look().other, 'Rental building, business or empty lot']];
  const drawn = FACTORS.filter((f) => f.key !== 'park' && state.weights[f.key]).map((f) => f.label.toLowerCase());
  if (drawn.length) rows.push([look().place, `On the map: ${drawn.join(', ')}`]);
  const keys = rows.map(([colour, text]) => {
      const swatch = el('i');
      swatch.style.background = colour;
      return el('div', { className: 'key' }, swatch, text);
    });
  $('legend').replaceChildren(ramp, ...keys);
}

/**
 * Redraws the "Closest matches" list, or a hint when there is nothing to list.
 *
 * To show more or fewer matches, change the 6 in `.slice(0, 6)`.
 */
function drawBest() {
  const ready = anyWeight();
  const limits = budget();
  const top = ready ? rank(homes.filter((h) => homesInBudget(h, limits)), state.weights).slice(0, 6) : [];
  $('best-empty').hidden = top.length > 0;
  $('best-empty').textContent = ready ? 'No homes in your budget. Widen it to see matches.'
    : 'Say what you want close by, and the best homes in your budget will be listed here.';
  $('see-nearby').hidden = ready;
  $('see-matches').hidden = !ready;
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

// ---------- homes you're considering ----------

/**
 * Reads the saved homes from this browser into `state.saved`.
 *
 * Anything unreadable is treated as an empty list, so a damaged entry cannot break the page.
 */
function loadSaved() {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    // Homes saved before there was a choice of neighbourhood do not say which one they are in.
    state.saved = Array.isArray(list) ? list.filter((s) => typeof s?.address === 'string').map((s) => ({ area: FIRST_AREA, ...s })) : [];
  } catch { state.saved = []; }
}

/**
 * Replaces the saved homes, on the page and in this browser. Nothing is sent anywhere.
 *
 * It does not redraw. Call `drawShortlist` and `drawPins` afterwards.
 *
 * @param {{area: number, address: string, unit: string, asking: ?number, link: string}[]} list The new list.
 * @returns {boolean} False if the browser refused to store it, as some private windows do.
 */
function save(list) {
  state.saved = list;
  try {
    localStorage.setItem(STORE, JSON.stringify(list));
    return true;
  } catch { return false; } // private windows can refuse; the list still works until the page closes
}

/**
 * Whether two saved entries are the same home, so that adding it again replaces it.
 *
 * @param {{area: number, address: string, unit: string}} a A saved home.
 * @param {{area: number, address: string, unit: string}} b Another saved home.
 * @returns {boolean} True when the neighbourhood, the address and the unit all match.
 */
const sameHome = (a, b) => a.area === b.area && a.address === b.address && a.unit === b.unit;

/**
 * Finds a saved home on the map.
 *
 * @param {{area: number, address: string}} saved A saved home.
 * @returns {Object|undefined} Its entry in `index`, or undefined if it is in another neighbourhood or gone.
 */
const entryOf = (saved) => (saved.area === area.id ? find(index, saved.address)?.entry : undefined);

/**
 * Writes a saved home's name, such as "321, 1520 Hammond Gate NW".
 *
 * @param {{address: string, unit: string}} s A saved home.
 * @returns {string} The address, with the unit number first if it has one.
 */
const nameOf = (s) => (s.unit ? `${s.unit}, ${s.address}` : s.address);

/**
 * Writes the sentence comparing a home's asking price with its assessment.
 *
 * Without a unit number, a condo is compared with the typical value in its building.
 *
 * @param {{unit: string, asking: ?number}} saved A saved home.
 * @param {{place: Object, units: Map<string, number>}} entry Its entry in `index`.
 * @returns {string} One or two sentences. With no asking price, only the assessment.
 */
function valueLine(saved, entry) {
  const own = entry.units.get(saved.unit);
  const assessed = own ?? entry.place.value;
  const what = own ? `Assessed at ${money(assessed)}` : `Homes here are typically assessed at ${money(assessed)}`;
  if (!saved.asking) return `${what}.`;
  const percent = gap(saved.asking, assessed);
  const side = percent ? `${Math.abs(percent)}% ${percent > 0 ? 'above' : 'below'} that` : 'about the same';
  return `Asking ${money(saved.asking)}. ${what}, so the price is ${side}.`;
}

/**
 * Redraws the list of homes you're considering, best match first.
 *
 * To show something new about each home, add it to `card` here.
 */
function drawShortlist() {
  const scored = anyWeight() ? homes.map((h) => [matchScore(h, state.weights), h.units]) : [];
  const cards = state.saved.map((saved) => {
    const entry = entryOf(saved);
    return { saved, entry, score: entry ? matchScore(entry.place, state.weights) : null };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

  $('shortlist-empty').hidden = cards.length > 0;
  $('shortlist').replaceChildren(...cards.map(({ saved, entry, score }) => {
    const card = el('li', { className: 'saved' });
    const name = el('button', { type: 'button', textContent: nameOf(saved) });
    const elsewhere = saved.area !== area.id && city.areas.find((a) => a.id === saved.area);
    if (entry) name.onclick = () => pick(entry.place, true);
    if (elsewhere) name.onclick = () => showElsewhere(saved);
    const top = el('div', { className: 'row' }, name);
    if (score != null) top.append(el('span', { className: 'score num' }, `${Math.round(score)}`, el('small', { textContent: ' / 100' })));
    card.append(top);
    if (elsewhere) card.append(el('p', { className: 'note', textContent: `In ${elsewhere.name}.` }));
    else if (!entry) card.append(el('p', { className: 'note', textContent: 'This address is no longer on the map.' }));
    else {
      card.append(el('p', { textContent: valueLine(saved, entry) }));
      if (score == null) card.append(el('p', { className: 'note', textContent: 'Say what you want close by to score it.' }));
      else {
        card.append(el('div', { className: 'measures' }, ...FACTORS.filter((f) => state.weights[f.key]).map((f) => {
          const fill = el('b');
          fill.style.width = `${100 * closeness(entry.place[f.key], f)}%`;
          const distance = entry.place[f.key];
          return el('div', { className: 'measure' }, el('span', { textContent: f.label }), el('i', {}, fill),
            el('span', { className: 'num', textContent: distance == null ? 'None' : metres(distance) }));
        })), el('p', { textContent: `Beats ${betterThan(score, scored)}% of homes in ${area.name}.` }));
      }
    }
    const actions = el('div', { className: 'actions' });
    const link = parseLink(saved.link ?? '');
    if (link) actions.append(el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', textContent: 'View listing' }));
    const edit = el('button', { type: 'button', textContent: 'Edit', ariaLabel: `Edit ${nameOf(saved)}` });
    edit.onclick = () => openForm(saved);
    const remove = el('button', { type: 'button', textContent: 'Remove', ariaLabel: `Remove ${nameOf(saved)}` });
    remove.onclick = () => { save(state.saved.filter((s) => s !== saved)); drawShortlist(); drawPins(); drawPopup(); };
    const go = el('button', { type: 'button', textContent: 'Show', ariaLabel: `Show ${nameOf(saved)}` });
    go.onclick = () => showElsewhere(saved);
    actions.append(elsewhere ? go : edit, remove);
    card.append(actions);
    return card;
  }));
}

/**
 * Switches to the neighbourhood of a saved home, then selects the home.
 *
 * @param {{area: number, address: string}} saved A saved home.
 */
async function showElsewhere(saved) {
  if (!await openArea(saved.area)) return;
  const place = entryOf(saved)?.place;
  if (place) pick(place, true);
}

/**
 * Replaces the price labels on the map with one for each saved home.
 *
 * Does nothing until the map exists. Only needed when `state.saved` changes, not on every slider move.
 */
function drawPins() {
  if (!map) return;
  for (const pin of pins) pin.remove();
  pins = state.saved.flatMap((saved) => {
    const place = entryOf(saved)?.place;
    if (!place) return [];
    const label = saved.asking ? `$${Math.round(saved.asking / 1000).toLocaleString('en-CA')}K` : 'Saved';
    const element = el('button', { type: 'button', className: 'pin num', textContent: label, ariaLabel: `${nameOf(saved)}, ${label}` });
    element.onclick = (event) => { event.stopPropagation(); pick(place, true); };
    return [new Marker({ element, anchor: 'bottom', offset: [0, -14] }).setLngLat(place.at).addTo(map)];
  });
}

/**
 * Shows the unit number box only when the typed address has more than one home.
 *
 * A unit typed as part of the address, such as "321-1520 Hammond Gate", is copied into the box.
 */
function showUnitField() {
  const hit = find(index, $('add-address').value);
  $('add-unit-row').hidden = !(hit && needsUnit(hit.entry));
  if (hit?.unit && !$('add-unit').value) $('add-unit').value = hit.unit;
}

/**
 * Shows a problem under the form and moves to the box that caused it.
 *
 * @param {?string} field Id of the box to mark, or null to clear every mark.
 * @param {string} message What to fix, or "" to hide the message.
 */
function complain(field, message) {
  for (const id of ['add-address', 'add-unit', 'add-asking', 'add-link']) $(id).setAttribute('aria-invalid', id === field);
  $('add-error').textContent = message;
  if (field) $(field).focus();
}

let editing = null; // the saved home being edited, or null when adding

/**
 * Opens the form, filled in with whatever is already known.
 *
 * @param {{address?: string, unit?: string, asking?: ?number, link?: string}} home An entry of
 *   `state.saved` to edit it, or any other object to add a new home.
 */
function openForm(home = {}) {
  const { address = '', unit = '', asking = null, link = '' } = home;
  editing = state.saved.includes(home) ? home : null;
  $('add-submit').textContent = editing ? 'Save changes' : 'Add home';
  $('add-address').value = address;
  $('add-unit').value = unit;
  $('add-asking').value = asking ? money(asking) : '';
  $('add-link').value = link;
  complain(null, '');
  showUnitField();
  show('saved');
  $('add').open = true;
  $('add').scrollIntoView({ block: 'center' });
  $(!address ? 'add-address' : $('add-unit-row').hidden || unit ? 'add-asking' : 'add-unit').focus({ preventScroll: true });
}

/**
 * Checks the form, then saves the home and shows it on the map.
 *
 * The first problem found is explained under the form and nothing is saved.
 *
 * @param {SubmitEvent} event The form's submit event.
 */
function submitHome(event) {
  event.preventDefault();
  const typed = $('add-address').value.trim();
  if (!typed) return complain('add-address', 'Enter the address of the home.');
  const hit = find(index, typed);
  if (!hit) return complain('add-address', `That address isn’t in ${area.name}. Check the number and street, or switch to its neighbourhood first.`);
  const { entry } = hit;
  const unit = needsUnit(entry) ? $('add-unit').value.trim().toLowerCase().replace(/^#/, '') || hit.unit : '';
  if (unit && !entry.units.has(unit)) {
    $('add-unit-row').hidden = false;
    return complain('add-unit', `There’s no unit ${unit} at ${entry.address}. Check the number, or leave it blank to use the building’s typical value.`);
  }
  const asking = parsePrice($('add-asking').value);
  if (Number.isNaN(asking)) return complain('add-asking', 'Enter the price as a number, such as 479,900.');
  const link = parseLink($('add-link').value);
  if (link == null) return complain('add-link', 'Enter a web address that starts with https://, or leave this blank.');

  const home = { area: area.id, address: entry.address, unit, asking, link };
  const kept = save([...state.saved.filter((s) => s !== editing && !sameHome(s, home)), home]);
  editing = null;
  $('add-submit').textContent = 'Add home';
  $('add-form').reset();
  $('add-unit-row').hidden = true;
  $('add').open = false;
  complain(null, '');
  if (!kept) {
    $('add').open = true;
    $('add-error').textContent = 'Added, but this browser won’t save it. It will be gone when you close the page.';
  }
  drawShortlist();
  drawPins();
  pick(entry.place, true);
}

/**
 * Connects the "Add a home" form once at startup: suggestions, the unit box and saving.
 */
function buildForm() {
  $('add-form').onsubmit = submitHome;
  $('add-address').oninput = () => {
    $('address-list').replaceChildren(...suggest(index, $('add-address').value).map((a) => el('option', { value: a })));
    showUnitField();
  };
  $('add-link').onchange = () => {
    // Some listing links spell out the address; use it if so.
    const hit = $('add-address').value ? null : find(index, $('add-link').value);
    if (!hit) return;
    $('add-address').value = hit.entry.address;
    showUnitField();
  };
}

/**
 * Redraws the panel and the map from `state`. Call this after changing `state`.
 */
function refresh() {
  document.querySelector(`[name=mode][value=${state.mode}]`).checked = true;
  drawBudget();
  drawLegend();
  drawShortlist();
  drawBest();
  drawPopup();
  paint();
}

let queued = false;

/**
 * Calls `refresh` once on the next screen redraw, however many times it is asked.
 *
 * Use this for sliders, and `refresh` for single clicks.
 */
function refreshSoon() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; refresh(); });
}

/**
 * Fills in what the panel says about the current neighbourhood: its name, prices and date.
 *
 * Call it whenever `area` changes, followed by `refresh`, which colours the price bars.
 */
function drawArea() {
  $('area-name').textContent = area.name;
  document.title = `Edmonton home finder: ${area.name}`;
  $('source').replaceChildren('Data from ',
    el('a', { href: 'https://data.edmonton.ca', textContent: 'City of Edmonton Open Data' }),
    ' and ', el('a', { href: 'https://www.openstreetmap.org/copyright', textContent: 'OpenStreetMap' }),
    `, downloaded ${new Date(area.built + 'T12:00').toLocaleDateString('en-CA', { dateStyle: 'long' })}.`);

  const prices = homes.flatMap((h) => h.prices);
  const bins = [];
  for (let from = BUDGET.min; from < BUDGET.max; from += BUDGET.step) {
    const last = from + BUDGET.step >= BUDGET.max;
    bins.push([from, prices.filter((p) => p >= from && (last || p < from + BUDGET.step)).length]);
  }
  const tallest = Math.max(1, ...bins.map(([, n]) => n));
  $('histogram').replaceChildren(...bins.map(([from, n]) => {
    const bar = el('i');
    bar.dataset.from = from;
    bar.style.height = `${(100 * n) / tallest}%`;
    return bar;
  }));
}

/**
 * Sets up the side panel once at startup: the sliders, the colour switch and their handlers.
 *
 * The slider range comes from BUDGET, and the "close by" sliders come from FACTORS in score.js.
 */
function buildPanel() {
  $('intro').textContent = 'Select any building for its details.';

  const low = $('budget-low'), high = $('budget-high');
  for (const input of [low, high]) Object.assign(input, BUDGET);
  low.value = BUDGET.min;
  high.value = BUDGET.max;
  /**
   * Makes the handler for one budget slider.
   *
   * @param {HTMLInputElement} input Either `low` or `high`.
   * @returns {function(): void} Runs on each movement: stops the handles crossing, then saves the budget.
   */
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

// ---------- choosing a neighbourhood ----------

/**
 * Downloads one neighbourhood.
 *
 * @param {number} id Its id in city.json.
 * @returns {Promise<Object>} The contents of its data file. Fails if it cannot be loaded.
 */
async function loadArea(id) {
  const response = await fetch(`data/areas/${id}.json`);
  if (!response.ok) throw new Error(`data/areas/${id}.json: ${response.status}`);
  return response.json();
}

/**
 * Makes a downloaded neighbourhood the current one, replacing `area`, `places`, `homes` and `index`.
 *
 * It does not redraw anything.
 *
 * @param {Object} data What `loadArea` returned.
 */
function useArea(data) {
  area = data;
  places = [];
  byId.clear();
  painted.clear();
  for (const source of ['buildings', 'markers']) {
    for (const f of area[source].features) {
      const place = { ...f.properties, id: f.id, source, at: middle(f.geometry) };
      if (place.kind === 'home') place.prices = place.homes ? place.homes.map(([, , value]) => value) : [place.value];
      places.push(place);
      byId.set(place.id, place);
      delete f.properties.homes; // the map itself never needs these
    }
  }
  homes = places.filter((p) => p.kind === 'home');
  index = buildIndex(homes);
}

let wanted = null; // the id most recently asked for, while it downloads

/**
 * Switches the whole page to another neighbourhood, and remembers it in this browser.
 *
 * If it cannot be loaded, the current one stays and a message appears under the search box.
 *
 * @param {number} id Its id in city.json.
 * @returns {Promise<boolean>} True once it is showing. False if it failed, or if another was chosen meanwhile.
 */
async function openArea(id) {
  wanted = id;
  if (id !== area.id) {
    const { name } = city.areas.find((a) => a.id === id);
    $('area-status').textContent = `Loading ${name}…`;
    let data;
    try { data = await loadArea(id); } catch (error) { console.warn(error); }
    if (wanted !== id) return false;
    if (!data) {
      $('area-status').textContent = `${name} didn’t load. Check your connection and try again.`;
      return false;
    }
    popup?.remove(); // while its building is still in `places`
    useArea(data);
    try { localStorage.setItem(AREA_STORE, id); } catch { /* private windows can refuse */ }
    $('address-list').replaceChildren();
    drawArea();
    for (const source of ['boundary', 'buildings', 'markers', 'places']) map.getSource(source)?.setData(area[source]);
    refresh();
    drawPins();
  }
  $('area-status').textContent = '';
  const [w, s, e, n] = area.bounds;
  map.fitBounds([[w, s], [e, n]], { padding: 24, pitch: map.getPitch(), bearing: map.getBearing() });
  return true;
}

/**
 * Connects the neighbourhood search box once at startup.
 *
 * With nothing typed, it lists every neighbourhood. The arrow keys move through the list, Enter chooses and
 * Escape closes it.
 */
function buildPicker() {
  const input = $('area-search'), list = $('area-list');
  let found = [], at = -1;

  /**
   * Highlights one line of the list.
   *
   * @param {number} i Its position, or -1 for none.
   */
  const mark = (i) => {
    at = i;
    for (const [n, line] of [...list.children].entries()) line.setAttribute('aria-selected', n === at);
    if (found[at]) input.setAttribute('aria-activedescendant', list.children[at].id);
    else input.removeAttribute('aria-activedescendant');
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  /** Closes the list. */
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', false); mark(-1); };
  /**
   * Switches to a neighbourhood and empties the box.
   *
   * @param {{id: number}} choice An entry of `found`.
   */
  const choose = ({ id }) => { input.value = ''; close(); input.blur(); openArea(id); };
  /** Opens the list, or refills it to match what has been typed. */
  const open = () => {
    const typed = input.value.trim();
    found = typed ? searchAreas(city.areas, typed) : city.areas;
    list.replaceChildren(...found.map((a, i) => {
      const line = el('li', { id: `area-${i}`, role: 'option' }, el('span', { textContent: a.name }),
        el('small', { textContent: ALSO_KNOWN[a.id] ? `was ${ALSO_KNOWN[a.id]}` : plural(a.homes, 'home') }));
      line.onclick = () => choose(a);
      return line;
    }));
    list.hidden = !found.length;
    input.setAttribute('aria-expanded', !list.hidden);
    $('area-status').textContent = found.length ? '' : `No neighbourhood matches “${typed}”.`;
    mark(typed && found.length ? 0 : -1);
  };

  list.onmousedown = (event) => event.preventDefault(); // keep typing in the box, so the list stays open for the click
  input.onfocus = input.oninput = input.onclick = open;
  input.onblur = () => {
    if (input.value) $('area-status').textContent = ''; // it may say that nothing matched
    input.value = '';
    close();
  };
  input.onkeydown = (event) => {
    if (event.key === 'Escape') return close();
    if (event.key === 'Enter' && found[at] && !list.hidden) return choose(found[at]);
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (list.hidden) open();
    const next = at + (event.key === 'ArrowDown' ? 1 : -1);
    if (found.length) mark(at < 0 && next < 0 ? found.length - 1 : (next + found.length) % found.length);
  };
}

// ---------- widgets ----------

/**
 * Opens one card and closes the others. On phones every card is already open, so it scrolls instead.
 *
 * @param {?string} name The `data-card` of a button in index.html, or null to close them all.
 */
function show(name) {
  for (const tab of document.querySelectorAll('.rail button')) {
    const open = tab.dataset.card === name;
    tab.setAttribute('aria-expanded', open);
    $(`${tab.dataset.card}-card`).classList.toggle('open', open);
  }
  if (name && PHONE.matches && map) $(`${name}-card`).scrollIntoView({ block: 'end' });
}

/**
 * Connects the buttons that open and close cards. Call once at startup.
 *
 * To add a widget, add a button and a card to index.html. Nothing is needed here.
 */
function buildWidgets() {
  for (const tab of document.querySelectorAll('.rail button')) {
    const { card } = tab.dataset;
    tab.onclick = () => show(tab.getAttribute('aria-expanded') === 'true' ? null : card);
    const shut = el('button', { type: 'button', className: 'shut', textContent: '×', ariaLabel: 'Close' });
    shut.onclick = () => { show(null); tab.focus(); };
    $(`${card}-card`).prepend(shut);
  }
  $('see-matches').onclick = () => show('best');
  $('see-nearby').onclick = () => show('nearby');
  show('nearby');
}

/**
 * Builds the dark mode button, which sits above the zoom buttons.
 *
 * @returns {Object} A MapLibre control, for `map.addControl`.
 */
function themeControl() {
  const button = el('button', { type: 'button', className: 'theme', title: 'Dark mode', ariaLabel: 'Dark mode' });
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/></svg>';
  button.setAttribute('aria-pressed', state.theme === 'dark');
  button.onclick = () => {
    setTheme(state.theme === 'dark' ? 'light' : 'dark');
    button.setAttribute('aria-pressed', state.theme === 'dark');
  };
  const box = el('div', { className: 'maplibregl-ctrl maplibregl-ctrl-group' }, button);
  return { onAdd: () => box, onRemove: () => box.remove() };
}

/**
 * Switches between light and dark, and remembers the choice in this browser.
 *
 * @param {string} name A key of THEMES.
 */
async function setTheme(name) {
  state.theme = document.documentElement.dataset.theme = name;
  try { localStorage.setItem(THEME_STORE, name); } catch { /* it still works until the page closes */ }
  refresh();
  // Streets looks the same in both themes, so there is nothing to download.
  if (state.basemap === 'plain') await swapBasemap();
}

/**
 * Builds the button that opens the map menu, which sits above the dark mode button.
 *
 * To add a map to the menu, add it to BASEMAPS in basemaps.js.
 *
 * @returns {Object} A MapLibre control, for `map.addControl`.
 */
function basemapControl() {
  const menu = el('fieldset', { className: 'basemaps', popover: 'auto' }, el('legend', { textContent: 'Map' }),
    ...Object.entries(BASEMAPS).map(([name, { label }]) => {
      const input = el('input', { type: 'radio', name: 'basemap', value: name, checked: name === state.basemap });
      input.onchange = () => setBasemap(name);
      return el('label', {}, input, label);
    }));
  const button = el('button', { type: 'button', className: 'layers', title: 'Change the map', ariaLabel: 'Change the map' });
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>';
  button.popoverTargetElement = menu;
  menu.addEventListener('beforetoggle', () => {
    const { top, left } = button.getBoundingClientRect();
    menu.style.top = `${top}px`;
    menu.style.right = `${document.documentElement.clientWidth - left + 8}px`;
  });
  const box = el('div', { className: 'maplibregl-ctrl maplibregl-ctrl-group' }, button, menu);
  return { onAdd: () => box, onRemove: () => box.remove() };
}

/**
 * Switches the map under the homes, and remembers the choice in this browser.
 *
 * @param {string} name A key of BASEMAPS.
 */
async function setBasemap(name) {
  state.basemap = name;
  try { localStorage.setItem(BASEMAP_STORE, name); } catch { /* it still works until the page closes */ }
  refresh();
  await swapBasemap();
}

/**
 * Downloads the chosen basemap and shows it. The homes are added again by `style.load`, in `start`.
 */
async function swapBasemap() {
  const { basemap: name, theme } = state;
  const style = await basemap();
  // Someone may have chosen another one while this was downloading.
  if (state.basemap === name && state.theme === theme) map.setStyle(style, { diff: false });
}

// ---------- details ----------

/**
 * Writes the price line used in the popup and the hover label.
 *
 * @param {Object} place A main building or marker, not a condo "part".
 * @returns {string} One price, a range for several homes, or a total for several accounts of another kind.
 */
function headline(place) {
  if (place.kind === 'none') return 'No assessment on this building';
  if (place.kind !== 'home') return `${money(place.total)}${place.units > 1 ? ' in total' : ''}`;
  if (place.units === 1) return money(place.value);
  return place.low === place.high ? `${money(place.low)} each` : `${money(place.low)} to ${money(place.high)}`;
}

/**
 * Builds the contents of the popup for a building.
 *
 * To add a fact, push a string onto `facts`. It must be a property of the building in its data file,
 * so new facts also need adding to `summarise` in scripts/build_data.py.
 *
 * @param {Object} place A main building or marker, not a condo "part".
 * @returns {HTMLElement} The popup contents, not yet on the page.
 */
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
  if (place.kind === 'land') facts.push('Empty lot or unfinished house');
  if (place.year) facts.push(`built ${place.year}`);
  if (place.lot) facts.push(`${Math.round(place.lot).toLocaleString('en-CA')} m² lot`);
  const line = facts.join(', ');
  box.append(el('h3', { textContent: place.address + more }),
    el('p', { className: 'price num', textContent: headline(place) }),
    el('p', { textContent: line.charAt(0).toUpperCase() + line.slice(1) }));
  if (place.kind === 'home') {
    const score = matchScore(place, state.weights);
    if (score != null) box.append(el('p', { textContent: `Match: ${Math.round(score)} out of 100` }));
    const heads = ['Walk', 'Drive'].map((text) => el('th', { scope: 'col', textContent: text }));
    box.append(el('table', {}, el('tr', {}, el('td'), ...heads), ...FACTORS.map(({ key, one }) => {
      const name = el('th', { scope: 'row', textContent: one });
      if (place[`${key}_name`]) name.append(el('small', { textContent: place[`${key}_name`] }));
      return el('tr', {}, name, ...[place[key], place[`${key}_drive`]].map((far) =>
        el('td', { className: 'num', textContent: far == null ? 'None' : metres(far) })));
    })));
    const look = el('button', { type: 'button', className: 'quiet', textContent: 'Street view' });
    // The popup sits on the building that was clicked, which in a condo complex may not be `place`.
    look.onclick = () => openStreetView(place.address, popup.getLngLat().toArray());
    const buttons = el('div', { className: 'buttons' }, look);
    box.append(buttons);
    const addresses = [...new Set((place.homes ?? [[place.address]]).map(([address]) => address))];
    // With many addresses in one complex, leave the choice to the form.
    for (const address of addresses.length > 3 ? [''] : addresses) {
      const known = state.saved.some((s) => s.area === area.id && s.address === address);
      const label = known && place.units === 1 ? 'Edit this home'
        : addresses.length > 1 && address ? `Consider ${address.split(' ')[0]}` : 'Consider this home';
      const button = el('button', { type: 'button', textContent: label });
      button.onclick = () => openForm(state.saved.find((s) => s.area === area.id && s.address === address && place.units === 1) ?? { address });
      buttons.append(button);
    }
  }
  return box;
}

/**
 * Opens Google Street View over the map, facing a home.
 *
 * Google is not told the home's location before this runs. Closing the window removes the viewer again.
 *
 * @param {string} title The address to show above the viewer.
 * @param {[number, number]} at Longitude and latitude of the building.
 */
function openStreetView(title, at) {
  const dialog = $('street');
  $('street-title').textContent = title;
  $('street-link').href = mapsUrl(at);
  $('street-view').replaceChildren(
    el('iframe', { src: embedUrl(at), title: `Street view of ${title}`, allowFullscreen: true }));
  dialog.onclose = () => $('street-view').replaceChildren();
  dialog.showModal();
}

/**
 * Refills the open popup, so that it keeps up with the sliders and the saved homes.
 */
function drawPopup() {
  if (popup) popup.setDOMContent(details(byId.get(state.picked)));
}

/**
 * Selects a building: highlights it, opens its popup and optionally moves the map to it.
 *
 * To change how close the map flies in, edit `zoom` and `pitch` in the `flyTo` line.
 *
 * @param {Object} building An entry of `places`.
 * @param {boolean} fly True to move the map there, as the "Closest matches" list does.
 */
function pick(building, fly = false) {
  const place = wholeOf(building);
  popup?.remove();
  state.picked = place.id;
  popup = new Popup({ maxWidth: '19rem', offset: 12, ...(fly && { anchor: 'bottom' }) })
    .setLngLat(building.at).setDOMContent(details(place)).addTo(map);
  const mine = popup;
  popup.on('close', () => { if (popup === mine) { state.picked = null; popup = null; paint(); } });
  if (fly) {
    // Aim low enough to leave room for the popup above the building.
    const height = map.getContainer().clientHeight;
    const low = Math.min(height - 24, Math.max(height * 0.85, popup.getElement().offsetHeight + 20));
    map.flyTo({ center: place.at, zoom: 17, pitch: 55, offset: [0, low - height / 2] });
  } else makeRoom();
  paint();
}

/**
 * Nudges the map if the popup has opened under the widgets or past the edge of the map.
 */
function makeRoom() {
  const box = popup.getElement().getBoundingClientRect();
  const edge = map.getContainer().getBoundingClientRect();
  const nudge = (from, to, least, most) => (from < least ? from - least : Math.max(0, Math.min(to - most, from - least)));
  const x = nudge(box.left, box.right, edge.left + (PHONE.matches ? 8 : COVERED), edge.right - 8);
  const y = nudge(box.top, box.bottom, edge.top + 8, edge.bottom - 44); // clear of the map credits
  if (x || y) map.panBy([x, y]);
}

// ---------- map ----------

/**
 * Finds the centre of a shape, used to place its popup.
 *
 * @param {Object} geometry A GeoJSON Point or Polygon.
 * @returns {[number, number]} Longitude and latitude. For a polygon, the centre of its bounding box.
 */
function middle(geometry) {
  if (geometry.type === 'Point') return geometry.coordinates;
  const ring = geometry.coordinates[0];
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/**
 * Downloads the style of the chosen basemap. The choices are in basemaps.js.
 *
 * @returns {Promise<Object>} A MapLibre style, or a plain background if the download fails.
 */
async function basemap() {
  try {
    const { basemap: name, theme } = state;
    const response = await fetch(styleUrl(name, theme));
    if (!response.ok) throw new Error(response.status);
    return dress(await response.json(), name, THEMES[theme].street);
  } catch (error) {
    console.warn('Basemap unavailable, showing homes only.', error);
    return { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': look().street?.ground ?? '#edf2f4' } }] };
  }
}

/**
 * Adds our data to the map: the boundary, buildings, dots and amenities.
 *
 * A source is data and a layer is how to draw it. Layers added with `firstLabel` sit underneath the
 * street names. Amenity layers start hidden, and `paint` shows them. Call each time a street map
 * has loaded, because changing the street map clears everything.
 */
function addLayers() {
  const { ink, halo, place: placeColour } = look();
  const { layers } = map.getStyle();
  // Some street maps draw one-way arrows between the roads, so look for the names after the last road.
  const firstLabel = layers[layers.findLastIndex((l) => l.type !== 'symbol') + 1]?.id;
  const canLabel = Boolean(map.getStyle().glyphs);
  const colour = ['to-color', ['coalesce', ['feature-state', 'colour'], look().out]];

  map.addSource('boundary', { type: 'geojson', data: area.boundary });
  map.addSource('buildings', { type: 'geojson', data: area.buildings,
    attribution: '<a href="https://data.edmonton.ca">City of Edmonton Open Data</a>' });
  map.addSource('markers', { type: 'geojson', data: area.markers });
  map.addSource('places', { type: 'geojson', data: area.places });

  map.addLayer({ id: 'boundary', type: 'line', source: 'boundary',
    paint: { 'line-color': ink, 'line-width': 1.5, 'line-dasharray': [3, 2] } }, firstLabel);
  map.addLayer({ id: 'near-bike', type: 'line', source: 'places', filter: ['==', ['get', 'kind'], 'bike'],
    layout: { visibility: 'none' }, paint: { 'line-color': placeColour, 'line-width': 3 } }, firstLabel);
  map.addLayer({ id: 'buildings', type: 'fill-extrusion', source: 'buildings', paint: {
    'fill-extrusion-color': colour, 'fill-extrusion-height': ['max', ['get', 'height'], 2],
    'fill-extrusion-vertical-gradient': true } }, firstLabel);
  // Dots stand in for houses, so they shrink along with them.
  const shrink = (far, near) => ['interpolate', ['linear'], ['zoom'], 12, far, 16, near];
  map.addLayer({ id: 'markers', type: 'circle', source: 'markers', paint: {
    'circle-color': colour, 'circle-radius': shrink(1.5, 6), 'circle-stroke-color': halo, 'circle-stroke-width': shrink(0, 2) } });

  for (const key of ['transit', 'playground', 'school']) {
    const filter = ['==', ['get', 'kind'], key];
    map.addLayer({ id: `near-${key}`, type: 'circle', source: 'places', filter, layout: { visibility: 'none' }, paint: {
      'circle-color': placeColour, 'circle-radius': key === 'transit' ? 4 : 7,
      'circle-stroke-color': halo, 'circle-stroke-width': 2 } });
    if (canLabel && key !== 'transit') {
      map.addLayer({ id: `near-${key}-name`, type: 'symbol', source: 'places', filter,
        layout: { visibility: 'none', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
          'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.8], 'text-max-width': 9 },
        paint: { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 2 } });
    }
  }
}

/**
 * Connects the mouse to the map: click to select, and hover for a label.
 *
 * Touch screens get clicks only. Call once, after the first `addLayers`.
 */
function listen() {
  const layers = ['markers', 'buildings'];
  /**
   * Finds the building or dot under the mouse.
   *
   * @param {Object} e A MapLibre mouse event.
   * @returns {Object|undefined} The entry of `places`, or undefined over empty map.
   */
  const under = (e) => map.getLayer('buildings') && byId.get(map.queryRenderedFeatures(e.point, { layers })[0]?.id);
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

/**
 * Runs the whole page: loads the data, builds the panel, then creates the map.
 *
 * To change the opening view, edit `pitch`, `bearing` and `zoom` in the `easeTo` line.
 *
 * @returns {Promise<void>} Fails if the homes cannot be loaded, which shows the message below.
 */
async function start() {
  try { state.basemap = known(localStorage.getItem(BASEMAP_STORE)); } catch { /* private windows can refuse */ }
  const styled = basemap(); // downloads while the homes do
  const list = await fetch('data/city.json');
  if (!list.ok) throw new Error(`data/city.json: ${list.status}`);
  city = await list.json();
  city.areas = city.areas.filter((a) => a.homes);
  let last;
  try { last = Number(localStorage.getItem(AREA_STORE)); } catch { /* private windows can refuse */ }
  const [data, style] = await Promise.all([loadArea(city.areas.some((a) => a.id === last) ? last : FIRST_AREA), styled]);
  useArea(data);
  loadSaved();
  buildPanel();
  buildPicker();
  drawArea();
  buildWidgets();
  buildForm();
  refresh();

  const [w, s, e, n] = area.bounds;
  map = new Map({ container: 'map', style, bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 24 },
    maxPitch: 70, canvasContextAttributes: { antialias: true } });
  /** Centres the map in the part that the widgets leave clear. */
  const clear = () => map.setPadding({ left: PHONE.matches ? 0 : COVERED, top: 0, right: 0, bottom: 0 });
  clear();
  map.fitBounds([[w, s], [e, n]], { padding: 24, animate: false });
  PHONE.onchange = clear;
  map.addControl(basemapControl(), 'top-right');
  map.addControl(themeControl(), 'top-right');
  map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  map.on('style.load', () => {
    painted.clear();
    addLayers();
    paint();
  });
  map.on('load', () => {
    listen();
    drawPins();
    // Arrive looking straight down, then tilt to reveal the third dimension.
    map.easeTo({ pitch: 55, bearing: -25, zoom: map.getZoom() + 0.25, duration: 2200 });
  });
}

start().catch((error) => {
  console.error(error);
  $('area-name').textContent = 'The homes did not load';
  $('intro').textContent = 'Run "python scripts/build_data.py", then open this page through a local web server.';
});
