# Task 4: run the whole insurance app from the Docker Hub images with plain `docker run` (no compose).
# Run from the repo root in PowerShell:
#   node scripts/docker/make-env-files.mjs          # once: writes .data/docker-run/*.env from .env
#   powershell -ExecutionPolicy Bypass -File scripts/docker/task4-run-containers.ps1
# Remove everything again (data volumes are kept):
#   powershell -ExecutionPolicy Bypass -File scripts/docker/task4-run-containers.ps1 -Remove

param(
  [string]$HubUser = 'yashrajadomo',
  [string]$Tag = '1.0.0',
  [switch]$Remove
)
$ErrorActionPreference = 'Continue'  # native docker errors are checked via `$LASTEXITCODE (Assert-Ok)
$Net = 'insurance-net'
$EnvDir = Join-Path (Get-Location) '.data\docker-run'
$Services = 'ai-agents', 'quote-policy', 'claims', 'payments-billing', 'notification-document', 'customer-product', 'identity-access'
$All = @('frontend', 'gateway') + $Services[($Services.Count - 1)..0] + @('rabbitmq', 'postgres')

if ($Remove) {
  docker rm -f $All 2>$null | Out-Null
  docker network rm $Net 2>$null | Out-Null
  Write-Host 'Removed the Task 4 containers and network (volumes ins-* kept).'
  return
}

if (-not (Test-Path (Join-Path $EnvDir 'claims.env'))) { throw 'Run: node scripts/docker/make-env-files.mjs' }

function Wait-Healthy([string]$Name) {
  Write-Host -NoNewline "  waiting for $Name to be healthy"
  for ($i = 0; $i -lt 60; $i++) {
    $s = docker inspect --format '{{.State.Health.Status}}' $Name
    if ($s -eq 'healthy') { Write-Host ' ... healthy'; return }
    Write-Host -NoNewline '.'
    Start-Sleep -Seconds 3
  }
  docker logs --tail 30 $Name
  throw "$Name did not become healthy"
}

# Hardening every app container gets (same as docker-compose.yml)
$Hardening = @('--restart', 'unless-stopped', '--init', '--read-only',
  '--security-opt', 'no-new-privileges:true', '--cap-drop', 'ALL')
function Assert-Ok([string]$What) { if ($LASTEXITCODE -ne 0) { throw "failed: $What" } }

Write-Host '== Step 1: pull the 9 images from Docker Hub'
foreach ($img in $Services + @('gateway', 'frontend')) { docker pull -q "$HubUser/insurance-${img}:$Tag"; Assert-Ok "pull $img" }

Write-Host '== Step 2: network and volumes'
docker network inspect $Net 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { docker network create $Net | Out-Null }
foreach ($v in 'ins-pgdata', 'ins-rabbitdata', 'ins-documents') { docker volume create $v | Out-Null }

Write-Host '== Step 3: infrastructure (Postgres + RabbitMQ)'
$InitSh = (Resolve-Path 'infrastructure\postgres\init.sh').Path
docker run -d --name postgres --network $Net --restart unless-stopped `
  --env-file "$EnvDir\postgres.env" `
  -v ins-pgdata:/var/lib/postgresql/data `
  -v "${InitSh}:/docker-entrypoint-initdb.d/10-init.sh:ro" `
  --health-cmd 'pg_isready -h 127.0.0.1 -U postgres -d postgres' --health-interval 5s --health-retries 20 `
  pgvector/pgvector:0.8.1-pg17 | Out-Null; Assert-Ok 'run postgres'
docker run -d --name rabbitmq --hostname rabbitmq --network $Net --restart unless-stopped `
  -p 127.0.0.1:5672:5672 -p 127.0.0.1:15672:15672 `
  --env-file "$EnvDir\rabbitmq.env" -v ins-rabbitdata:/var/lib/rabbitmq `
  --health-cmd 'rabbitmq-diagnostics -q check_port_connectivity' --health-interval 10s --health-retries 12 `
  rabbitmq:4.1-management-alpine | Out-Null; Assert-Ok 'run rabbitmq'
Wait-Healthy postgres
Wait-Healthy rabbitmq

Write-Host '== Step 4: the 7 services (event consumers first, identity-access last)'
$Ports = @{ 'identity-access' = 4001; 'customer-product' = 4002; 'quote-policy' = 4003; 'claims' = 4004; 'payments-billing' = 4005; 'notification-document' = 4006; 'ai-agents' = 4007 }
foreach ($svc in $Services) {
  $port = $Ports[$svc]
  $extra = @()
  if ($svc -eq 'notification-document') { $extra = @('-v', 'ins-documents:/data') }
  docker run -d --name $svc --network $Net -p "127.0.0.1:${port}:${port}" `
    --env-file "$EnvDir\$svc.env" @Hardening --tmpfs /tmp:size=64m --memory 384m --cpus 0.5 @extra `
    "$HubUser/insurance-${svc}:$Tag" | Out-Null; Assert-Ok "run $svc"
  Wait-Healthy $svc
}

Write-Host '== Step 5: gateway, then frontend'
docker run -d --name gateway --network $Net -p 127.0.0.1:8080:8080 `
  --env-file "$EnvDir\gateway.env" @Hardening --tmpfs /tmp:size=64m --memory 384m --cpus 0.5 `
  "$HubUser/insurance-gateway:$Tag" | Out-Null; Assert-Ok 'run gateway'
Wait-Healthy gateway
docker run -d --name frontend --network $Net -p 3000:3000 `
  @Hardening --tmpfs /tmp:size=32m --memory 128m --cpus 0.25 `
  "$HubUser/insurance-frontend:$Tag" | Out-Null; Assert-Ok 'run frontend'
Wait-Healthy frontend

Write-Host ''
docker ps --filter "network=$Net" --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
Write-Host ''
Write-Host 'App: http://localhost:3000   RabbitMQ UI: http://localhost:15672 (user insurance)'
