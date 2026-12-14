import assert from 'node:assert/strict';
import { isPointVisibleOnGlobe, sphericalCenterDot } from '../src/renderer/features/places/globe-visibility';

// 1. India (Jodhpur 26.25N, 73.0E) centered vs Brazil (-15S, -55W) -> behind Earth
const dotIndiaVsBrazil = sphericalCenterDot(-15, -55, 26.25, 73.0);
assert.ok(dotIndiaVsBrazil < -0.5, `Expected negative dot product for opposite hemisphere, got ${dotIndiaVsBrazil}`);
assert.equal(isPointVisibleOnGlobe(-15, -55, 2.35, 26.25, 73.0), false, 'India pin must be hidden when rotated to South America');

// 2. Same hemisphere: Mumbai (19.1N, 72.9E) viewed from Jodhpur (26.25N, 73.0E) -> visible
assert.equal(isPointVisibleOnGlobe(26.25, 73.0, 2.35, 19.1, 72.9), true, 'India pin visible when facing India');

// 3. Grazing edge Tokyo (35.7N, 139.7E) vs New York (40.7N, -74.0W) at zoom 2 -> behind horizon margin
assert.equal(isPointVisibleOnGlobe(40.7, -74.0, 2.35, 35.7, 139.7), false, 'Limb-grazing opposite pin excluded cleanly');

// 4. High zoom planar mode (z >= 6) keeps valid coordinates active
assert.equal(isPointVisibleOnGlobe(26.25, 73.0, 12, 26.9, 75.8), true);
assert.equal(isPointVisibleOnGlobe(26.25, 73.0, 2.35, Number.NaN, 73.0), false);

console.log(JSON.stringify({ globeOcclusionCheck: 'PASS', dotIndiaVsBrazil: Number(dotIndiaVsBrazil.toFixed(4)) }));
