"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stillAgentPng = void 0;
exports.createAgentAssets = createAgentAssets;
const session_1 = require("./session.js");
const models_1 = require("./models.js");
const agents_1 = require("./agents.js");
var agentIcon_1 = require("./agentIcon.js");
Object.defineProperty(exports, "stillAgentPng", { enumerable: true, get: function () { return agentIcon_1.stillAgentPng; } });
/** Compatibility API. New hosts consume agents-list with includeIcons directly. */
function createAgentAssets(options) {
    const session = (0, session_1.createSessionService)(options.host, options);
    const client = new agents_1.AgentClient(session, { signal: options.signal });
    return { async read(input) {
            const backend = (0, session_1.requireBackend)(input.backend);
            if (!input.expectedAccount || !Array.isArray(input.agentUids) || input.agentUids.length > 20
                || input.agentUids.some(uid => !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uid)))
                throw new models_1.ToolingError('INVALID_REQUEST', 'Choose up to twenty visible agents.');
            const remaining = new Set(input.agentUids.map(uid => uid.toLowerCase())), icons = {};
            for (let offset = 0; remaining.size; offset += 100) {
                if (offset >= 10000)
                    throw new models_1.ToolingError('API_ERROR', 'The agent directory is too large.');
                const result = await client.dispatch({ action: 'agents-list', backend, expectedAccount: input.expectedAccount,
                    environmentUid: input.environmentUid, includeIcons: true, limit: 100, offset }, backend);
                if (result.status !== 'success')
                    throw new models_1.ToolingError(result.error?.code || 'API_ERROR', result.summary);
                const page = result.data;
                for (const agent of page.results)
                    if (remaining.delete(agent.uid) && agent.icon)
                        icons[agent.uid] = agent.icon;
                if (!page.results.length || offset + page.results.length >= page.count)
                    break;
            }
            if ((await session.status(backend, true)).username !== input.expectedAccount)
                throw new models_1.ToolingError('AUTH_REJECTED', 'The MainSequence account changed.');
            return icons;
        } };
}
