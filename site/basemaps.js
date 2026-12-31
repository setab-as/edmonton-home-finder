// The maps that can sit under the homes. No page code in here.

const STYLES = 'https://tiles.openfreemap.org/styles/';

/**
 * The choices in the map menu, in order. `style` names an OpenFreeMap style for each theme.
 *
 * To add one, add an entry here. Nothing else is needed unless it has photos.
 */
export const BASEMAPS = {
  plain: { label: 'Plain', style: { light: 'positron', dark: 'dark' } },
  streets: { label: 'Streets', style: { light: 'liberty', dark: 'liberty' }, palette: 'light' },
  // Only the names are used from this style. The photos replace the rest of it.
  satellite: { label: 'Satellite', style: { light: 'positron', dark: 'positron' }, palette: 'dark', photos: true },
};

const PHOTOS = {
  type: 'raster', tileSize: 256, maxzoom: 20,
  tiles: ['https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  attribution: 'Powered by <a href="https://www.esri.com">Esri</a>: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
};

/**
 * Checks a saved choice, which may be missing or out of date.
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
 * Prepares a downloaded style: drops its buildings, since we draw ours, then recolours it or adds photos.
 *
 * @param {Object} style A MapLibre style. It is changed in place.
 * @param {string} name A key of BASEMAPS.
 * @param {Object} [colours] New colours for the plain map: `ground`, `water`, `green`, `road` and `name`.
 * @returns {Object} The same style.
 */
export function dress(style, name, colours) {
  style.layers = style.layers.filter((l) => !/^building(-3d)?$/.test(l.id));
  if (BASEMAPS[name].photos) {
    const names = style.layers.filter((l) => l.type === 'symbol');
    for (const { layout, paint } of names) {
      // Road shields bring their own background, so their text stays as it is.
      if (paint && !layout?.['icon-image']) {
        Object.assign(paint, { 'text-color': '#ffffff', 'text-halo-color': '#131c21', 'text-halo-width': 1.5 });
      }
    }
    style.sources.photos = PHOTOS;
    style.layers = [{ id: 'photos', type: 'raster', source: 'photos' }, ...names];
  } else if (name === 'plain' && colours) recolour(style.layers, colours);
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
