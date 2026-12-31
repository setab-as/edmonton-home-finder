// Web addresses for Google Street View. No map or page code in here.

/**
 * Writes a location the way Google expects it, which is the reverse of our data.
 *
 * @param {[number, number]} at Longitude and latitude.
 * @returns {string} Latitude, then longitude, to about 10 cm.
 */
const spot = ([lng, lat]) => `${lat.toFixed(6)},${lng.toFixed(6)}`;

/**
 * The address of a Street View that can sit inside our page.
 *
 * Google shows the nearest photo and turns the camera towards `at`. This needs no key, but Google does
 * not document it. If it stops working, switch to the Maps Embed API, which needs a free key.
 *
 * @param {[number, number]} at Longitude and latitude.
 * @returns {string} An address for an iframe.
 */
export const embedUrl = (at) => 'https://maps.google.com/maps?'
  + new URLSearchParams({ layer: 'c', cbll: spot(at), cbp: '11,0,0,0,0', output: 'svembed' });

/**
 * The address of the same view on Google Maps itself. Google documents this one.
 *
 * @param {[number, number]} at Longitude and latitude.
 * @returns {string} An address for a link.
 */
export const mapsUrl = (at) => 'https://www.google.com/maps/@?'
  + new URLSearchParams({ api: 1, map_action: 'pano', viewpoint: spot(at) });
