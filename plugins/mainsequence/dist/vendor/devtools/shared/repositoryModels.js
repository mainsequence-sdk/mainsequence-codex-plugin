"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.codeRepositoryFromResponse = codeRepositoryFromResponse;
exports.codeRepositoryBranchFromResponse = codeRepositoryBranchFromResponse;
exports.gitHubRepositoryBindingFromResponse = gitHubRepositoryBindingFromResponse;
const models_1 = require("./models.js");
class ApiError extends models_1.ToolingError {
    constructor(message) { super('API_ERROR', message); }
}
function requiredSingleLine(value, label) {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized || /[\r\n]/.test(normalized))
        throw new ApiError(`${label} is required.`);
    return normalized;
}
function requiredObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new ApiError(`${label} must be an object.`);
    }
    return value;
}
/** A label nothing depends on: missing or empty is null, never a reason to refuse the record. */
function optionalLabel(value, label) {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (!normalized)
        return null;
    if (/[\r\n]/.test(normalized))
        throw new ApiError(`${label} must be a single line.`);
    return normalized;
}
function optionalSingleLine(value, label) {
    if (value == null)
        return value;
    return requiredSingleLine(value, label);
}
function codeRepositoryFromResponse(value, label) {
    const payload = requiredObject(value, label);
    if (!Array.isArray(payload.branches))
        throw new ApiError(`${label}.branches must be an array.`);
    return {
        uid: requiredSingleLine(payload.uid, `${label} UID`),
        code_repository_name: requiredSingleLine(payload.code_repository_name, `${label} name`),
        code_repository_type: requiredSingleLine(payload.code_repository_type, `${label} type`),
        primary_language: requiredSingleLine(payload.primary_language, `${label} primary language`),
        framework: requiredSingleLine(payload.framework, `${label} framework`),
        github_repository_binding_uid: optionalSingleLine(payload.github_repository_binding_uid, `${label} GitHubRepositoryBinding UID`),
        branches: payload.branches.map((branch, index) => {
            const item = requiredObject(branch, `${label}.branches[${index}]`);
            return {
                uid: requiredSingleLine(item.uid, `${label}.branches[${index}] UID`),
                repository_branch: requiredSingleLine(item.repository_branch, `${label}.branches[${index}] repository branch`)
            };
        })
    };
}
function codeRepositoryBranchFromResponse(value, label) {
    const payload = requiredObject(value, label);
    if (typeof payload.is_initialized !== 'boolean') {
        throw new ApiError(`${label}.is_initialized must be a boolean.`);
    }
    return {
        uid: requiredSingleLine(payload.uid, `${label} UID`),
        code_repository_uid: requiredSingleLine(payload.code_repository_uid, `${label} CodeRepository UID`),
        code_repository_name: requiredSingleLine(payload.code_repository_name, `${label} CodeRepository name`),
        repository_branch: requiredSingleLine(payload.repository_branch, `${label} repository branch`),
        github_repository_binding_uid: optionalSingleLine(payload.github_repository_binding_uid, `${label} GitHubRepositoryBinding UID`),
        is_initialized: payload.is_initialized
    };
}
function gitHubRepositoryBindingFromResponse(value, label) {
    const payload = requiredObject(value, label);
    return {
        uid: requiredSingleLine(payload.uid, `${label} UID`),
        code_repository_uid: requiredSingleLine(payload.code_repository_uid, `${label} CodeRepository UID`),
        code_repository_name: requiredSingleLine(payload.code_repository_name, `${label} CodeRepository name`),
        repo_name: requiredSingleLine(payload.repo_name, `${label} repository name`),
        github_full_name: optionalLabel(payload.github_full_name, `${label} GitHub full name`),
        git_ssh_url: optionalSingleLine(payload.git_ssh_url, `${label} SSH URL`),
        git_repo_url: optionalSingleLine(payload.git_repo_url, `${label} Git URL`)
    };
}
