// What the benchmark on one's own computer asks of the model's server.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contextOf, modelName } from '../local/run.mjs';

describe('the benchmark on one\'s own computer', () => {
  it('takes the only model that is there, or the one that is asked for', () => {
    assert.equal(modelName(undefined, [{ id: 'one' }]), 'one');
    assert.equal(modelName('two', [{ id: 'one' }, { id: 'org/two:30b' }, { id: 'two' }]), 'two');
    assert.equal(modelName(undefined, [{ id: 'org/two:30b' }]), 'org/two:30b');
    assert.throws(() => modelName(undefined, [{ id: 'one' }, { id: 'two' }]), /--model/);
    assert.throws(() => modelName('three', [{ id: 'one' }]), /no model "three"/);
    assert.throws(() => modelName(undefined, [{ id: '/home/me/a model.gguf' }]), /--alias/);
  });

  it('refuses a context that is too small for Tilee', () => {
    const props = (n_ctx) => ({ default_generation_settings: { n_ctx } });
    assert.equal(contextOf(props(65_536)), 65_536);
    assert.throws(() => contextOf(props(16_384)), /--ctx-size 131072/);
    assert.throws(() => contextOf({}), /GET \/props/);
  });
});
