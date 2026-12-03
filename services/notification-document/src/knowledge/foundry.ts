// The Azure AI Foundry client now lives in the shared service-kit (claims uses it too). Re-exported here so
// the knowledge-base modules keep their imports.
export {
  AiError,
  FoundryClient,
  v1BaseUrl,
  messageText,
  type AiClient,
  type ChatMessage,
  type ChatResult,
  type ContentPart,
  type FoundryOptions,
} from '@insurance/service-kit';
