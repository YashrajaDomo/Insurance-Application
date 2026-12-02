#!/usr/bin/env bash
# Provisions (idempotently) the Azure resources the knowledge base / AI assistant needs, then writes the
# non-secret settings and the storage connection string into the git-ignored .env:
#   - a private StorageV2 account + private blob container for original documents (no anonymous access, TLS 1.2)
#   - on the existing Azure AI Foundry resource: a text-embedding-3-small deployment and a gpt-5-nano chat deployment
#     (pay-per-token SKUs, no idle cost; the first SKU with available quota is used). gpt-oss-20b was the first
#     choice, but on this account it is only offered with fine-tuning quotas, so a standard deployment is refused.
# Existing resources are reused; nothing is deleted. Requires `az login` with rights to create resources in the group.
#
# Usage: bash scripts/kb/provision-azure.sh [resource-group] [foundry-account] [storage-account] [location]
set -euo pipefail

RG="${1:-Sample}"
FOUNDRY="${2:-Foundry-yashraj}"
STORAGE="${3:-insurancedocsyashraj}"
LOCATION="${4:-eastus}"
CONTAINER="insurance-documents"
EMBED_DEPLOYMENT="text-embedding-3-small"
CHAT_DEPLOYMENT="gpt-5-nano"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

echo "== Storage account $STORAGE"
if az storage account show -g "$RG" -n "$STORAGE" -o none 2>/dev/null; then
  echo "   exists, reusing"
else
  az storage account create -g "$RG" -n "$STORAGE" -l "$LOCATION" --sku Standard_LRS --kind StorageV2 \
    --allow-blob-public-access false --min-tls-version TLS1_2 --https-only true --access-tier Hot -o none
  echo "   created"
fi
# Enforce the security settings even on a reused account.
az storage account update -g "$RG" -n "$STORAGE" --allow-blob-public-access false --min-tls-version TLS1_2 \
  --https-only true -o none
CONN="$(az storage account show-connection-string -g "$RG" -n "$STORAGE" --query connectionString -o tsv)"
az storage container create --name "$CONTAINER" --connection-string "$CONN" --public-access off -o none
echo "   private container '$CONTAINER' ready"

deploy() { # name model version format
  if az cognitiveservices account deployment show -g "$RG" -n "$FOUNDRY" --deployment-name "$1" -o none 2>/dev/null; then
    echo "   deployment $1 exists, reusing"
    return
  fi
  for sku in GlobalStandard DataZoneStandard; do
    if az cognitiveservices account deployment create -g "$RG" -n "$FOUNDRY" --deployment-name "$1"       --model-name "$2" --model-version "$3" --model-format "$4" --sku-name "$sku" --sku-capacity 50 -o none; then
      echo "   deployment $1 created ($sku)"
      return
    fi
    echo "   $sku not available for $1, trying the next SKU"
  done
  echo "   could not deploy $1 (no SKU with quota)" >&2
  exit 1
}
echo "== Azure AI Foundry $FOUNDRY"
deploy "$EMBED_DEPLOYMENT" text-embedding-3-small 1 OpenAI
deploy "$CHAT_DEPLOYMENT" gpt-5-nano 2025-08-07 OpenAI
ENDPOINT="$(az cognitiveservices account show -g "$RG" -n "$FOUNDRY" --query "properties.endpoints.\"OpenAI Language Model Instance API\"" -o tsv)"

echo "== Writing settings to .env (git-ignored)"
CONN="$CONN" ENDPOINT="$ENDPOINT" EMBED="$EMBED_DEPLOYMENT" CONTAINER="$CONTAINER" node - "$ROOT/.env" <<'NODE'
const fs = require('fs');
const file = process.argv[2];
let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const set = (key, value, onlyIfMissing = false) => {
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(text)) {
    if (!onlyIfMissing) text = text.replace(re, `${key}=${value}`);
  } else text += `${text.endsWith('\n') || text === '' ? '' : '\n'}${key}=${value}\n`;
};
if (!/AI assistant \/ knowledge base/.test(text)) text += '\n# ---- AI assistant / knowledge base (written by scripts/kb/provision-azure.sh) ----\n';
set('AZURE_AI_FOUNDRY_ENDPOINT', process.env.ENDPOINT);
set('AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT', process.env.EMBED);
set('AZURE_STORAGE_CONNECTION_STRING', process.env.CONN);
set('AZURE_STORAGE_CONTAINER', process.env.CONTAINER);
// The two values the user provides: created empty if missing, never overwritten.
set('AZURE_AI_FOUNDRY_API_KEY', '', true);
set('AZURE_AI_FOUNDRY_MODEL_ID', '', true);
fs.writeFileSync(file, text);
NODE
echo "   endpoint: $ENDPOINT"
echo "   chat deployment (AZURE_AI_FOUNDRY_MODEL_ID): $CHAT_DEPLOYMENT"
echo "Done."
