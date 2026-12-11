import { vhLog } from '../utils/log.js';
/**
 * Provider-specific parameters sent to SillyTavern vector APIs and the
 * Similharity plugin. The URL belongs to the embedding provider, not to the
 * vector storage backend (Qdrant, LanceDB, etc.).
 */

import { extension_settings } from '../../../../extensions.js';
import { textgen_types, textgenerationwebui_settings } from '../../../../textgen-settings.js';
import { oai_settings } from '../../../../openai.js';
import { secret_state } from '../../../../secrets.js';

/** VH-142: llama.cpp's physical batch size; the default when unset. */
export const LLAMACPP_DEFAULT_MAX_TOKENS = 4096;

/**
 * VH-142: the most tokens llama.cpp embeds in one text ("Max tokens per text",
 * llama.cpp's physical batch size). The plugin embeds longer texts in parts.
 * @param {object} settings
 * @returns {number}
 */
export function llamaCppMaxTokens(settings) {
    const value = Number(settings?.llamacpp_max_tokens);
    return Number.isInteger(value) && value >= 16 ? value : LLAMACPP_DEFAULT_MAX_TOKENS;
}

/**
 * Build provider-specific parameters for API requests.
 * @param {object} settings - VectHare settings
 * @param {boolean} isQuery - Whether this is a query operation
 * @returns {object} Provider-specific parameters
 */
export function getProviderSpecificParams(settings, isQuery = false) {
    const params = {};
    const source = settings.source;

    switch (source) {
        case 'extras':
            params.extrasUrl = extension_settings.apiUrl;
            params.extrasKey = extension_settings.apiKey;
            break;

        case 'cohere':
            params.input_type = isQuery ? 'search_query' : 'search_document';
            break;

        case 'ollama':
            params.apiUrl = settings.use_alt_endpoint
                ? settings.alt_endpoint_url
                : textgenerationwebui_settings.server_urls[textgen_types.OLLAMA];
            params.keep = !!settings.ollama_keep;
            break;

        case 'llamacpp':
            params.apiUrl = settings.use_alt_endpoint
                ? settings.alt_endpoint_url
                : textgenerationwebui_settings.server_urls[textgen_types.LLAMACPP];
            vhLog(`VectHare DEBUG llamacpp: use_alt_endpoint=${settings.use_alt_endpoint}, alt_endpoint_url="${settings.alt_endpoint_url}", ST_url="${textgenerationwebui_settings.server_urls[textgen_types.LLAMACPP]}", final apiUrl="${params.apiUrl}"`);
            params.maxTokensPerText = llamaCppMaxTokens(settings);
            break;

        case 'vllm':
            params.apiUrl = settings.use_alt_endpoint
                ? settings.alt_endpoint_url
                : textgenerationwebui_settings.server_urls[textgen_types.VLLM];
            break;

        case 'bananabread':
            params.apiUrl = settings.use_alt_endpoint
                ? settings.alt_endpoint_url
                : 'http://localhost:8008';
            // VH-116: the key VectHare saves in its settings (the panel writes it
            // there; SillyTavern's secret state does not give extensions the
            // key itself), as searches already use it. Secret state only as a
            // fallback for keys saved before.
            if (settings.bananabread_api_key) {
                params.apiKey = settings.bananabread_api_key;
            } else if (secret_state['bananabread_api_key']) {
                const secrets = secret_state['bananabread_api_key'];
                const activeSecret = Array.isArray(secrets) ? (secrets.find(s => s.active) || secrets[0]) : null;
                if (activeSecret?.value && !/^\*+/.test(String(activeSecret.value))) {
                    params.apiKey = activeSecret.value;
                }
            }
            break;

        case 'palm':
            params.api = 'makersuite';
            break;

        case 'vertexai':
            params.api = 'vertexai';
            params.vertexai_auth_mode = oai_settings.vertexai_auth_mode;
            params.vertexai_region = oai_settings.vertexai_region;
            params.vertexai_express_project_id = oai_settings.vertexai_express_project_id;
            break;

        default:
            break;
    }

    return params;
}

