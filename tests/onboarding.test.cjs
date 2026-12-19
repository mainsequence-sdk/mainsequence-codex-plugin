const test = require('node:test');
const assert = require('node:assert/strict');
const { createOnboarding } = require('../dist/hosts/onboarding');

const context = { backend: 'https://example.test', account: 'Analyst' };
const checklist = { steps: [], done: 0, total: 0, currentStepKey: null, settled: true };
function fixture(answer = request => ({ schemaVersion: 1, action: request.action, status: 'success', summary: 'Read.', data: request.action === 'onboarding-link' ? { url: 'https://app.example/app' } : checklist })) {
  const requests = [], scopes = [];
  const discovery = { scoped: async (dispatch, args, run, options) => { scopes.push({ args, options }); return run(context, ''); } };
  const onboarding = createOnboarding(discovery, { preferences: async () => ({ commandCenterUrl: 'https://app.example' }) });
  const dispatch = async request => { requests.push(request); return answer(request); };
  return { requests, scopes, call: (name, args) => onboarding.call(name, { contextId: 'context', ...args }, dispatch) };
}

test('the checklist is read as the verified account, without an environment', async () => {
  const f = fixture();
  assert.deepEqual(await f.call('mainsequence_onboarding'), { summary: 'Read.', checklist });
  assert.deepEqual(f.requests, [{ action: 'onboarding', backend: context.backend, expectedAccount: context.account }]);
  assert.deepEqual(f.scopes[0].options, { environment: false });
});

test('the panel\'s presses reach devtools, and Command Center opens from the saved URL', async () => {
  const f = fixture();
  await f.call('mainsequence_onboarding_step', { stepKey: 'connect_cloud', action: 'turn_off' });
  assert.deepEqual(f.requests.at(-1), { action: 'onboarding-step', backend: context.backend, expectedAccount: context.account, stepKey: 'connect_cloud', stepAction: 'turn_off' });
  assert.deepEqual(await f.call('mainsequence_onboarding_step', { action: 'open_command_center' }), { summary: 'Read.', url: 'https://app.example/app' });
  assert.deepEqual(f.requests.at(-1), { action: 'onboarding-link', commandCenterUrl: 'https://app.example' });
  for (const args of [{ stepKey: 'connect_cloud', action: 'delete' }, { stepKey: '../x', action: 'redo' }, { action: 'redo' }]) {
    await assert.rejects(f.call('mainsequence_onboarding_step', args), error => error.code === 'INVALID_REQUEST');
  }
  assert.equal(f.requests.length, 2);
});

test('a failure keeps the checklist devtools read again; a sign-in failure ends the view', async () => {
  const stale = fixture(request => ({ schemaVersion: 1, action: request.action, status: 'failure', summary: 'That step is not on your checklist any more; the checklist was read again.',
    error: { code: 'INVALID_REQUEST', message: 'That step is not on your checklist any more.' }, data: checklist }));
  const answer = await stale.call('mainsequence_onboarding_step', { stepKey: 'connect_cloud', action: 'mark_done' });
  assert.deepEqual([answer.error.code, answer.checklist], ['INVALID_REQUEST', checklist]);
  const signedOut = fixture(request => ({ schemaVersion: 1, action: request.action, status: 'failure', summary: 'Sign in again.', error: { code: 'AUTH_REJECTED', message: 'Sign in again.' } }));
  await assert.rejects(signedOut.call('mainsequence_onboarding'), error => error.code === 'AUTH_REJECTED');
});
