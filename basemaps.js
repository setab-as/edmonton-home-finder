// The maps that can sit under the homes. No page code in here.

const STYLES = 'https://tiles.openfreemap.org/styles/';

/**
 * The choices in the map menu, in order. `style` names an OpenFreeMap style for each theme.
 *
 * To add one, add an entry here. Nothing else is needed.
 */
export const BASEMAPS = {
  plain: { label: 'Plain', style: { light: 'positron', dark: 'dark' } },
  streets: { label: 'Streets', style: { light: 'liberty', dark: 'liberty' }, palette: 'light' },
};

/**
 * Checks a saved choice, which may be missing or no longer offered.
 *
 * @param {?string} name What the browser had saved.
 * @returns {string} A key of BASEMAPS.
 */
export const known = (name) => (Object.hasOwn(BASEMAPS, name ?? '') ? name : 'plain');

/**
 * The address of the style to download for a basemap.
 *
 * @param {string} name A key of BASEMAPS.
 * @param {string} theme Either `light` or `dark`.
 * @returns {string} A web address.
 */
export const styleUrl = (name, theme) => STYLES + BASEMAPS[name].style[theme];

/**
 * Which set of colours shows up best on a basemap. Only the plain map follows dark mode.
 *
 * @param {string} name A key of BASEMAPS.
 * @param {string} theme Either `light` or `dark`.
 * @returns {string} Either `light` or `dark`.
 */
export const paletteFor = (name, theme) => BASEMAPS[name].palette ?? theme;

/**
 * Prepares a downloaded style: drops its buildings, since we draw ours, then recolours the plain map.
 *
 * @param {Object} style A MapLibre style. It is changed in place.
 * @param {string} name A key of BASEMAPS.
 * @param {Object} [colours] New colours for the plain map: `ground`, `water`, `green`, `road` and `name`.
 * @returns {Object} The same style.
 */
export function dress(style, name, colours) {
  style.layers = style.layers.filter((l) => !/^building(-3d)?$/.test(l.id));
  if (name === 'plain' && colours) recolour(style.layers, colours);
  return style;
}

/**
 * Changes the main colours of a street map.
 *
 * @param {Object[]} layers The layers of a MapLibre style. They are changed in place.
 * @param {Object} colours The `street` of an entry in THEMES, in app.js.
 */
function recolour(layers, { ground, water, green, road, name }) {
  for (const { id, type, paint = {} } of layers) {
    if (type === 'background') paint['background-color'] = ground;
    else if (type === 'symbol') Object.assign(paint, { 'text-color': name, 'text-halo-color': ground });
    else if (type === 'fill' && id.startsWith('water')) paint['fill-color'] = water;
    else if (type === 'fill' && /wood|park/.test(id)) paint['fill-color'] = green;
    else if (type === 'fill' && id.startsWith('landuse')) paint['fill-color'] = ground;
    else if (type === 'line' && id === 'waterway') paint['line-color'] = water;
    else if (type === 'line' && /^highway/.test(id)) paint['line-color'] = id.endsWith('casing') ? ground : road;
  }
}
