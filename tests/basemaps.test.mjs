import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASEMAPS, dress, known, paletteFor, styleUrl } from '../site/basemaps.js';

const NIGHT = { ground: '#000001', water: '#000002', green: '#000003', road: '#000004', name: '#000005' };

/** A small stand-in for a downloaded street map style. */
const style = () => ({
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'https://example.com' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#fff' } },
    { id: 'water', type: 'fill', paint: { 'fill-color': '#00f' } },
    { id: 'building', type: 'fill' },
    { id: 'building-3d', type: 'fill-extrusion' },
    { id: 'highway-name-minor', type: 'symbol', layout: {}, paint: { 'text-color': '#333' } },
    { id: 'road_shield_us', type: 'symbol', layout: { 'icon-image': 'shield' }, paint: { 'text-color': '#333' } },
  ],
});
const ids = (s) => s.layers.map((l) => l.id);

test('only a basemap we offer is accepted, and anything else becomes plain', () => {
  assert.deepEqual(Object.keys(BASEMAPS), ['plain', 'streets']);
  assert.equal(known('streets'), 'streets');
  for (const bad of [null, undefined, '', 'satellite', 'toString']) assert.equal(known(bad), 'plain');
});

test('dark mode only changes the plain map', () => {
  assert.notEqual(styleUrl('plain', 'light'), styleUrl('plain', 'dark'));
  assert.equal(styleUrl('streets', 'light'), styleUrl('streets', 'dark'));
  assert.equal(paletteFor('streets', 'dark'), 'light');
  assert.equal(paletteFor('plain', 'dark'), 'dark');
  assert.equal(paletteFor('plain', 'light'), 'light');
});

test('every basemap leaves out its own buildings', () => {
  for (const name of Object.keys(BASEMAPS)) {
    assert.ok(!ids(dress(style(), name)).some((id) => id.startsWith('building')), name);
  }
});

test('the plain map is recoloured only when colours are given', () => {
  assert.equal(dress(style(), 'plain').layers[0].paint['background-color'], '#fff');
  assert.equal(dress(style(), 'plain', NIGHT).layers[0].paint['background-color'], NIGHT.ground);
  assert.equal(dress(style(), 'streets', NIGHT).layers[0].paint['background-color'], '#fff');
});
