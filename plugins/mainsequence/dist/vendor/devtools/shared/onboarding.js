"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OnboardingClient = exports.ONBOARDING_ACTIONS = exports.ONBOARDING_STEP_ACTIONS = void 0;
exports.isOnboardingAction = isOnboardingAction;
exports.parseOnboardingChecklist = parseOnboardingChecklist;
exports.onboardingSummary = onboardingSummary;
exports.validateOnboardingRequest = validateOnboardingRequest;
exports.commandCenterAppUrl = commandCenterAppUrl;
exports.openCommandCenter = openCommandCenter;
exports.runOnboardingAction = runOnboardingAction;
const models_1 = require("./models.js");
const session_1 = require("./session.js");
/**
 * The platform's guided onboarding checklist, read and changed as the signed-in person.
 *
 * The platform decides which steps a person sees, their order, where each is done and whether it
 * is done: `GET /api/v1/onboarding/` returns them, and `POST /api/v1/onboarding/steps/{key}/`
 * changes one and returns the whole checklist again. Every step the platform sends is kept, in its
 * order and under its tutorial: a step devtools has never heard of is shown, never left out. Its
 * words are the platform's: devtools has none of its own, and names a step sent without a title by its key.
 */
/** The actions the platform's step route takes without further input. */
exports.ONBOARDING_STEP_ACTIONS = ['mark_done', 'turn_off', 'turn_on', 'redo'];
exports.ONBOARDING_ACTIONS = ['onboarding', 'onboarding-step', 'onboarding-check', 'onboarding-link'];
function isOnboardingAction(action) {
    return typeof action === 'string' && exports.ONBOARDING_ACTIONS.includes(action);
}
const STEP_KEY = /^[a-z][a-z0-9_]{0,63}$/;
/** `run_migration_job` as "Run migration job". */
function readableKey(key) {
    const words = key.replace(/[_-]+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : key;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** A non-empty text the platform sent, or null: words are optional and never make a step unreadable. */
function words(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}
/** A step as the platform sends it, or null when its key or state is missing. Its values are never checked against a list. */
function parseStep(value) {
    if (!isRecord(value))
        return null;
    const key = words(value.key), scope = words(value.scope), place = words(value.place), status = words(value.status);
    if (!key || !scope || !place || !status || typeof value.turned_off !== 'boolean')
        return null;
    const state = { status, turnedOff: value.turned_off };
    return { key, scope, place, ...state, completedAt: words(value.completed_at), completedHow: words(value.completed_how),
        tutorial: words(value.tutorial), tutorialTitle: words(value.tutorial_title), title: words(value.title) ?? readableKey(key), description: words(value.description),
        answer: words(value.answer), repositoryName: words(value.repository_name), repositoryUid: words(value.repository_uid),
        unlocks: Array.isArray(value.unlocks) ? value.unlocks.map(words).filter((item) => item !== null) : [],
        note: words(value.note), completedWhen: words(value.completed_when),
        localCheck: place === 'harness' && value.local_check === 'repository_setup' ? 'repository_setup' : null,
        label: words(value.status_label) ?? readableKey(state.turnedOff ? 'turned_off' : status), scopeLabel: words(value.scope_label) ?? readableKey(scope),
        placeLabel: words(value.place_label) ?? (place === 'harness' ? null : readableKey(place)), actions: stepActions(value.actions, state) };
}
/** The person's actions as the platform lists them; while it lists none, the ones its step route takes in the step's state. */
function stepActions(value, step) {
    if (Array.isArray(value))
        return value.filter(isRecord).filter(item => typeof item.action === 'string' && STEP_KEY.test(item.action))
            .map(item => ({ action: item.action, label: words(item.label) ?? readableKey(item.action) }));
    const actions = step.turnedOff ? ['turn_on'] : step.status === 'done' ? ['redo'] : ['mark_done', 'turn_off'];
    return actions.map(action => ({ action, label: readableKey(action) }));
}
/** A tutorial's introduction as the platform sends it: its text and points, or null without a text. */
function introductionOf(value) {
    if (!isRecord(value) || !words(value.text))
        return null;
    const points = Array.isArray(value.points) ? value.points.map(words).filter((item) => item !== null) : [];
    return { text: words(value.text), points };
}
function progress(steps) {
    const counted = steps.filter(step => !step.turnedOff), done = counted.filter(step => step.status === 'done').length;
    return { done, total: counted.length, settled: done === counted.length };
}
/**
 * The checklist from the platform's body: every step in the platform's order, and the tutorials they
 * belong to. Throws `API_ERROR` for anything but an object with a `steps` list. A step whose key or
 * state cannot be read is counted in `unreadable`, and the checklist is then never settled.
 */
function parseOnboardingChecklist(value) {
    if (!isRecord(value) || !Array.isArray(value.steps))
        throw new models_1.ToolingError('API_ERROR', 'The backend returned an onboarding checklist that could not be read.');
    const parsed = value.steps.map(parseStep).filter((step) => step !== null);
    const unreadable = value.steps.length - parsed.length;
    const tutorialTitles = new Map();
    for (const step of parsed)
        tutorialTitles.set(step.tutorial, tutorialTitles.get(step.tutorial) ?? step.tutorialTitle);
    const described = new Map((Array.isArray(value.tutorials) ? value.tutorials : []).filter(isRecord)
        .map(item => [words(item.key), item]).filter(([key]) => key !== null));
    const steps = parsed.map(({ tutorialTitle: _, ...step }, index) => ({ ...step, number: index + 1 }));
    const tutorials = [...tutorialTitles].map(([key, title], index) => {
        const own = steps.filter(step => step.tutorial === key);
        const platform = described.get(key);
        return { key, title: title ?? words(platform?.title) ?? (key === null ? null : readableKey(key)), introduction: introductionOf(platform?.introduction),
            number: index + 1, stepKeys: own.map(step => step.key), ...progress(own) };
    });
    const { done, total, settled } = progress(steps);
    const current = steps.find(step => step.key === words(value.current_step_key)) ?? steps.find(step => !step.turnedOff && step.status !== 'done') ?? steps.at(-1);
    return { steps, tutorials, done, total, currentStepKey: current?.key ?? null, currentTutorialKey: current?.tutorial ?? null, settled: settled && !unreadable, unreadable };
}
/** One line for the result summary, which a model reads too. */
function onboardingSummary(checklist) {
    const unreadable = checklist.unreadable ? ` ${checklist.unreadable} more could not be read by this version of the MainSequence tools; update them.` : '';
    if (!checklist.steps.length)
        return unreadable ? `No onboarding step can be shown.${unreadable}` : 'There are no onboarding steps to show.';
    const counts = `${checklist.done} of ${checklist.total} onboarding steps done.`;
    const current = checklist.steps.find(step => step.key === checklist.currentStepKey);
    if (!current || current.turnedOff || current.status === 'done')
        return `${counts}${unreadable || ' Every step is done or turned off.'}`;
    const tutorial = checklist.tutorials.find(item => item.key === current.tutorial);
    const position = tutorial?.title ? `${tutorial.title}, step ${tutorial.stepKeys.indexOf(current.key) + 1} of ${tutorial.stepKeys.length}` : `step ${current.number}`;
    const repository = current.repositoryName
        ? `, in the repository ${current.repositoryName}${current.repositoryUid ? ` (UID ${current.repositoryUid})` : ''}` : '';
    // How to do a harness step is the tutorial in its repository, not words of the platform or of devtools. Setting that
    // repository up here is the person's press in the host, which then checks it and marks its step done.
    const name = current.repositoryName, setUp = name && current.repositoryUid
        ? `. If ${name} is not set up on this computer yet, the person sets it up from MainSequence first; then follow` : ' by following';
    const tutorialGuidance = current.localCheck ? '. The person presses Set up locally on this step in MainSequence, which checks it on this computer and marks it done'
        : name ? `${setUp} the tutorial and guidance in ${name} (its AGENTS.md) until the step is complete` : '';
    const place = current.place === 'harness' ? `, done here in the code assistant${tutorialGuidance}` : ` (${current.placeLabel})`;
    const completedWhen = current.place === 'harness' && current.completedWhen ? ` ${current.completedWhen}` : '';
    return `${counts} Next: ${position}, ${current.title}${repository}${place}.${completedWhen}${unreadable}`;
}
function validString(value) {
    return typeof value === 'string' && !!value.trim() && !/[\r\n\0]/.test(value);
}
function validateOnboardingRequest(request) {
    if (request.backend !== undefined && typeof request.backend !== 'string')
        throw new models_1.ToolingError('INVALID_REQUEST', 'Backend must be a URL string.');
    if (request.action === 'onboarding-step' || request.action === 'onboarding-check') {
        if (typeof request.stepKey !== 'string' || !STEP_KEY.test(request.stepKey))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Name the onboarding step by its key.');
    }
    if (request.action === 'onboarding-check') {
        if (!validString(request.baseDir))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Name the repositories folder.');
        if (request.copy !== undefined && !validString(request.copy))
            throw new models_1.ToolingError('INVALID_REQUEST', 'The copy must be a folder path.');
        if (request.mark !== undefined && typeof request.mark !== 'boolean')
            throw new models_1.ToolingError('INVALID_REQUEST', 'mark must be a boolean.');
    }
    if (request.action === 'onboarding-step') {
        if (typeof request.stepAction !== 'string' || !STEP_KEY.test(request.stepAction))
            throw new models_1.ToolingError('INVALID_REQUEST', `Name one of the step's actions, such as ${exports.ONBOARDING_STEP_ACTIONS.join(', ')}.`);
    }
    if (request.action === 'onboarding-link' && !validString(request.commandCenterUrl))
        throw new models_1.ToolingError('INVALID_REQUEST', 'Set the Command Center URL in the settings to open Command Center.');
}
/** Command Center's own address, where every `command_center` step is done. Only HTTP(S) without credentials. */
function commandCenterAppUrl(commandCenterUrl) {
    let url;
    try {
        url = new URL(commandCenterUrl.trim());
    }
    catch {
        throw new models_1.ToolingError('INVALID_REQUEST', 'Enter an absolute Command Center URL.');
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        throw new models_1.ToolingError('INVALID_REQUEST', 'Links must use HTTP(S) without embedded credentials.');
    url.pathname = '/app';
    url.search = '';
    url.hash = '';
    return url.href;
}
const ONBOARDING_PATH = '/api/v1/onboarding/';
/** The signed-in person's checklist. Requests go through the given session, so an account-bound session keeps its account. */
class OnboardingClient {
    session;
    signal;
    backend;
    constructor(session, backend, signal) {
        this.session = session;
        this.signal = signal;
        this.backend = (0, session_1.requireBackend)(backend);
    }
    /** `GET /api/v1/onboarding/`. A person without an Organization is answered `FORBIDDEN`. */
    async read() {
        this.signal?.throwIfAborted();
        return parseOnboardingChecklist(await this.session.request(this.backend, 'GET', ONBOARDING_PATH));
    }
    /**
     * `POST /api/v1/onboarding/steps/{key}/`: the answer is the whole checklist. A step the person
     * does not see any more is answered 404; the checklist is then read again and returned with
     * `stale: true`, so the host shows the list the platform has now.
     */
    async act(stepKey, stepAction) {
        if (!STEP_KEY.test(stepKey) || !STEP_KEY.test(stepAction))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Name an onboarding step and one of its actions.');
        this.signal?.throwIfAborted();
        try {
            return { checklist: parseOnboardingChecklist(await this.session.request(this.backend, 'POST', `${ONBOARDING_PATH}steps/${encodeURIComponent(stepKey)}/`, { action: stepAction })), stale: false };
        }
        catch (error) {
            if (!(error instanceof models_1.ToolingError) || error.httpStatus !== 404)
                throw error;
            return { checklist: await this.read(), stale: true };
        }
    }
}
exports.OnboardingClient = OnboardingClient;
/** `onboarding-link`: opens Command Center, where the `command_center` steps are done. It needs no session. */
async function openCommandCenter(commandCenterUrl, host) {
    const url = commandCenterAppUrl(commandCenterUrl);
    if (!await host.openBrowser(url))
        throw new models_1.ToolingError('BROWSER_FAILED', 'Command Center could not open.');
    return { status: 'success', summary: 'Command Center opened in the browser.', data: { url } };
}
/** The `onboarding` and `onboarding-step` actions for `createDevTools().dispatch()`. */
async function runOnboardingAction(request, client) {
    if (request.action === 'onboarding') {
        const checklist = await client.read();
        return { status: 'success', summary: onboardingSummary(checklist), data: checklist };
    }
    const { checklist, stale } = await client.act(request.stepKey, request.stepAction);
    if (stale)
        return { status: 'failure', summary: 'That step is not on your checklist any more; the checklist was read again.',
            error: { code: 'INVALID_REQUEST', message: 'That step is not on your checklist any more.' }, data: checklist };
    return { status: 'success', summary: onboardingSummary(checklist), data: checklist };
}
