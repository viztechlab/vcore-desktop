# AI Backends & Providers

UI path: **Settings → AI Backends**.

## Concepts

- A **provider** (`ai_backend_configs`) is one model endpoint: name, providerType, apiType, baseUrl, modelId, auth and capabilities.
- A **provider group** (`ai_provider_groups`) shares one endpoint/credential across several model rows (auto-discovered models).
- Provider types commonly used: `opencode_zen` (default free keyless endpoint), `opencode_go`, `anthropic`, `openai_codex`, `github_copilot`, or a custom OpenAI-compatible provider.
- API type values: `chat-completions` (default), `messages` (Anthropic), `responses` (OpenAI Codex). Leave empty to use the provider default.

## Common setup

1. **Settings → AI Backends → Add provider** (or ask the assistant to use `vcore_settings` area `providers`, action `create`).
2. Pick providerType and modelId. Base URL is optional for built-ins (`opencode_zen` defaults to `https://opencode.ai/zen/v1`, `opencode_go` to `https://opencode.ai/zen/go/v1`).
3. Auth mode:
   - `api_key`: paste the API key; it is encrypted and write-only.
   - `oauth`: use **Sign in with OAuth** in the UI for `anthropic`, `openai_codex`, or `github_copilot`. Saving via API needs the `oauthAttemptId` from a completed sign-in; OAuth cannot be created from an API key alone.
4. Use **Discover models** (UI) or `vcore_settings` `providers` action `test` / UI **Test** to verify connectivity.
5. Mark one active provider as default; other providers can be fallbacks.

## Fields the settings tool understands (providers)

`name`, `code`, `providerType`, `apiType`, `baseUrl`, `useFullUrl`, `modelId`, `apiKey` (write-only), `clearApiKey`, `authMode`, `isActive`, `isDefault`, `isVision`, `supportsPdf`, `supportsAudio`, `supportsVideo`, `supportsImageGen`, `thinking`, `thinkingLevel`, `thinkingProfile`, `debugReasoning`, `maxTokens`, `contextWindow`, `temperature`, `topP`, `seed`, `fallbackBackendIds`, `retryCount`, `timeoutMs`, `defaultInstruction`, `comments`, `customHeaders` (object), `orchestratorConfig`.

## Multimodal & image generation

- Vision: `isVision:true`; other inputs: `supportsPdf`, `supportsAudio`, `supportsVideo`.
- If the main model lacks a modality, point `visionProxyBackendId` / `pdfProxyBackendId` / `audioProxyBackendId` / `videoProxyBackendId` at another provider id to handle that input.
- Image generation tool: `supportsImageGen:true` and optionally `imageGenProxyBackendId` (drawing provider). Video proxy uses `videoGenProxyBackendId`.
- `thinking` enables reasoning output; `thinkingProfile` / `thinkingLevel` tune effort. Leave unset for auto defaults.

## Provider groups

Area `provider-groups` manages shared endpoints with fields `name`, `providerType`, `apiType`, `baseUrl`, `useFullUrl`, `apiKey` (write-only), `authMode`, `customHeaders`, `isActive`, `models` (array of `{id, displayName, contextWindow, maxTokens, isVision, supportsPdf, supportsAudio, supportsVideo, supportsImageGen, temperature}`). Use `list`/`get`/`create`/`update`/`delete`.

## Notes

- `hasApiKey`, `hasOAuth`, `oauthAccount` are safe status flags; secrets are never returned by `get` or the UI API.
- `vcore_settings` outputs redact keys, tokens and custom auth headers. Never ask the user to paste a key into chat if they can enter it in the UI; if they do provide one, pass it only in the `apiKey` write field and do not repeat it.
