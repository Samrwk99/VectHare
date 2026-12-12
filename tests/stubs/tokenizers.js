// SillyTavern's tokenizer module, for tests: about four characters per token.
export async function getTokenCountAsync(text) { return Math.ceil(String(text ?? '').length / 4); }
export function getTokenCount(text) { return Math.ceil(String(text ?? '').length / 4); }
