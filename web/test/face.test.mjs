// node --test   (from picoceo-agent-client/ or picoceo-agent-client/web/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFace, faceMarkup, mouthTrack, stateLabel, shade, FACE_STYLES, DEFAULT_FACE } from '../lib/face.js';
import { normalizeConfig } from '../protocol.js';
import { DEMO_CONFIGS } from '../lib/demo.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

test('normalizeFace: defaults and validation never break the device', () => {
  assert.deepEqual(normalizeFace(undefined), { ...DEFAULT_FACE });
  assert.deepEqual(normalizeFace({ style: 'clown', color: 'teal' }), { ...DEFAULT_FACE });
  assert.deepEqual(normalizeFace({ style: 'Robot', color: '#AA11FF' }), { style: 'robot', color: '#aa11ff', image: '' });
  // Only the photo face carries an image, and only a safe one.
  assert.equal(normalizeFace({ style: 'orb', image: PNG }).image, '');
  assert.deepEqual(normalizeFace({ style: 'photo', image: PNG }), { style: 'photo', color: DEFAULT_FACE.color, image: PNG });
  assert.equal(normalizeFace({ style: 'photo', image: 'javascript:alert(1)' }).style, 'friendly');
  assert.equal(normalizeFace({ style: 'photo', image: 'data:text/html;base64,PHNjcmlwdD4=' }).style, 'friendly');
  assert.equal(normalizeFace({ style: 'photo', image: 'https://cdn.example/f.webp' }).image, 'https://cdn.example/f.webp');
});

test('normalizeConfig carries the face; demo agents each have one', () => {
  assert.deepEqual(normalizeConfig({}).face, { ...DEFAULT_FACE });
  assert.equal(normalizeConfig({ face: { style: 'minimal', color: '#112233' } }).face.style, 'minimal');
  for (const d of DEMO_CONFIGS) assert.ok(FACE_STYLES.includes(normalizeConfig(d).face.style), d.id);
});

test('faceMarkup draws every style with animatable parts', () => {
  for (const style of FACE_STYLES) {
    const svg = faceMarkup({ style, color: '#ff8800', image: style === 'photo' ? PNG : '' }, 'Maya');
    assert.match(svg, /^<svg class="face-svg"/);
    assert.match(svg, new RegExp(`data-style="${style}"`));
    assert.match(svg, /class="[^"]*mouth/, `${style} has a mouth`);
    assert.match(svg, /f-ripple/); // listening
    assert.match(svg, /f-think/);  // thinking
    assert.match(svg, /aria-label="Maya's face"/);
  }
  assert.match(faceMarkup({ style: 'photo', image: PNG }), /<image class="f-photo" href="data:image\/png/);
  // Names are escaped; gradient ids are unique per face on the page.
  assert.doesNotMatch(faceMarkup({}, '<b>x</b>'), /<b>/);
  const ids = [faceMarkup({}), faceMarkup({})].map((s) => s.match(/radialGradient id="([^"]+)"/)[1]);
  assert.notEqual(ids[0], ids[1]);
});

test('mouthTrack opens on vowels and closes on pauses', () => {
  const t = mouthTrack('Hi, Anna.');
  assert.ok(t.every((v) => v >= 0 && v <= 1));
  assert.ok(t[1] > 0.8, 'i is open');
  assert.equal(t[2], 0, 'comma closes the mouth');
  assert.ok(t[0] < t[1], 'consonant less open than vowel');
  assert.deepEqual(mouthTrack(''), [0]);
  assert.ok(mouthTrack('Chào bạn, tôi là Maya').some((v) => v > 0.8), 'Vietnamese vowels open the mouth');
});

test('stateLabel and shade', () => {
  assert.equal(stateLabel('listening'), 'Listening…');
  assert.equal(stateLabel('speaking', 'Maya'), 'Maya is speaking');
  assert.equal(shade('#000000', 0.5), '#808080');
  assert.equal(shade('#ffffff', -1), '#000000');
});
