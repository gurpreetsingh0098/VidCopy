const test = require('node:test');
const assert = require('node:assert/strict');
const Region = require('../src/region-geometry.js');

test('object-fit contain maps a central visible selection to native video pixels', () => {
  const map = Region.createVideoMap({ left: 100, top: 50, width: 800, height: 600, videoWidth: 1920, videoHeight: 1080, objectFit: 'contain', objectPosition: '50% 50%' });
  assert.equal(map.display.width, 800);
  assert.equal(map.display.height, 450);
  assert.equal(map.display.top, 125);
  const source = Region.clientRectToSource({ left: 200, top: 200, right: 500, bottom: 350 }, map);
  assert.deepEqual({ x: source.x, y: source.y, width: source.width, height: source.height }, { x: 240, y: 180, width: 720, height: 360 });
});

test('object-fit cover accounts for cropped source edges', () => {
  const map = Region.createVideoMap({ left: 0, top: 0, width: 800, height: 600, videoWidth: 1920, videoHeight: 1080, objectFit: 'cover', objectPosition: '50% 50%' });
  assert.equal(map.display.width, 1066.6666666666667);
  assert.equal(map.display.left, -133.33333333333337);
  const source = Region.clientRectToSource({ left: 0, top: 0, right: 800, bottom: 600 }, map);
  assert.equal(source.x, 240);
  assert.equal(source.width, 1440);
  assert.equal(source.y, 0);
  assert.equal(source.height, 1080);
});

test('object-position left top keeps the source origin at the viewport origin', () => {
  const map = Region.createVideoMap({ left: 10, top: 20, width: 800, height: 600, videoWidth: 1920, videoHeight: 1080, objectFit: 'contain', objectPosition: 'left top' });
  const source = Region.clientRectToSource({ left: 10, top: 20, right: 210, bottom: 120 }, map);
  assert.equal(source.x, 0);
  assert.equal(source.y, 0);
});

test('reverse drag is normalized and text crop is restricted to the selected box', () => {
  const map = Region.createVideoMap({ left: 0, top: 0, width: 640, height: 360, videoWidth: 1280, videoHeight: 720, objectFit: 'fill' });
  const rect = Region.clampClientRect({ left: 400, top: 250, right: 100, bottom: 50 }, map);
  assert.deepEqual([rect.left, rect.top, rect.right, rect.bottom], [100, 50, 400, 250]);
  const source = Region.clientRectToSource(rect, map);
  assert.deepEqual([source.x, source.y, source.width, source.height], [200, 100, 600, 400]);
});

test('selection outside letterboxed image area is clipped to the visible image', () => {
  const map = Region.createVideoMap({ left: 0, top: 0, width: 800, height: 600, videoWidth: 1920, videoHeight: 1080, objectFit: 'contain' });
  const rect = Region.clampClientRect({ left: 10, top: 10, right: 300, bottom: 300 }, map);
  assert.equal(rect.top, 75);
  const source = Region.clientRectToSource(rect, map);
  assert.equal(source.y, 0);
});
