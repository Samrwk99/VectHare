// SillyTavern's extensions/shared.js, for tests: no WebLLM in the test runner.
export function isWebLlmSupported() { return false; }
export async function getWebLlmProvider() { return null; }
