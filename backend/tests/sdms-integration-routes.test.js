'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeExamType } = require('../src/sdms/sdms-integration.routes');

test('SDMS exam type normalization matches EMS enrollment enum values', () => {
  assert.equal(normalizeExamType('REGULAR'), 'regular');
  assert.equal(normalizeExamType(' Supply '), 'supply');
  assert.equal(normalizeExamType('special_supply'), 'special_supply');
  assert.equal(normalizeExamType('  '), undefined);
});
