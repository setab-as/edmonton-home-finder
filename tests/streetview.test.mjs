import test from 'node:test';
import assert from 'node:assert/strict';
import { embedUrl, mapsUrl } from '../site/streetview.js';

const home = [-113.67277212345, 53.48545812345]; // longitude first, as in the data files

test('the viewer opens at the home, latitude first', () => {
  const url = new URL(embedUrl(home));
  assert.equal(url.origin, 'https://maps.google.com');
  assert.equal(url.searchParams.get('cbll'), '53.485458,-113.672772');
  assert.equal(url.searchParams.get('output'), 'svembed');
});

test('the backup link opens street view at the same spot', () => {
  const url = new URL(mapsUrl(home));
  assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/@');
  assert.equal(url.searchParams.get('api'), '1');
  assert.equal(url.searchParams.get('map_action'), 'pano');
  assert.equal(url.searchParams.get('viewpoint'), '53.485458,-113.672772');
});
