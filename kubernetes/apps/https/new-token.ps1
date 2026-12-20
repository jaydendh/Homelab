# Sets the Cloudflare API token that cert-manager uses to prove the domain.
#
#   1. Checks that kubectl is there and has a context, and prints the name of
#      that context (so you notice if it is another cluster).
#   2. Asks for the token. What you type is not shown.
#   3. Asks Cloudflare if the token is active and lists the zones it sees: it must
#      be exactly one, crimsonbadger.org (a wider token is refused). Nothing is
#      changed in the cluster before this works.
#   4. Creates the namespace https if it is missing.
#   5. Creates or replaces the Secret cloudflare-api-token (key api-token) in
#      the namespace https. It builds the Secret text itself and pipes it to
#      `kubectl apply --server-side -n https -f -`. Server-side apply keeps no
#      copy of the data in an annotation, which kubectl describe would show.
#
# The token is in memory only: no file, no kubectl argument, no output. It never
# shows it, also not in an error. Windows PowerShell 5.1.
#
# Make the token in Cloudflare first, with only these two rights, for the one
# zone crimsonbadger.org:  Zone / DNS / Edit  and  Zone / Zone / Read.
#
# Run it:  powershell -ExecutionPolicy Bypass -File new-token.ps1
# To change the token, run it again: the Secret is replaced. cert-manager reads
# it at every renewal, so no pod needs a restart.

[CmdletBinding()]
param(
    # Only to test the script against a made-up Cloudflare. The defaults are the real ones.
    [string]$ApiBase = 'https://api.cloudflare.com/client/v4',
    [string]$Kubectl = 'kubectl',
    # Only for the same tests, so nobody has to type. Without it the script asks.
    [System.Security.SecureString]$Token
)

$ErrorActionPreference = 'Stop'

$namespace  = 'https'
$secretName = 'cloudflare-api-token'
$secretKey  = 'api-token'
$zoneName   = 'crimsonbadger.org'

# Old Windows PowerShell may not use TLS 1.2 by default, and Cloudflare needs it.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

function Fail([string]$message) {
    # Our own messages only: nothing from the token, from Cloudflare or from kubectl's output.
    [Console]::Error.WriteLine($message)
    exit 1
}

# kubectl writes warnings and "NotFound" to its error stream. With 'Stop',
# Windows PowerShell 5.1 turns every such line into an error, so for kubectl
# alone the setting is 'Continue' and only the exit code decides. Output is
# captured and never shown: it can contain the token.
function Invoke-Kubectl([string[]]$KubectlArgs, $InputLines = $null) {
    $ErrorActionPreference = 'Continue'
    if ($null -ne $InputLines) {
        $null = $InputLines | & $Kubectl @KubectlArgs 2>&1
    } else {
        $null = & $Kubectl @KubectlArgs 2>&1
    }
    return $LASTEXITCODE
}

# Asks Cloudflare and returns the answer. On any error it returns nothing: the
# error text could hold more than we want to show, so the caller says what failed.
function Invoke-Cloudflare([string]$Url, [string]$Bearer) {
    try {
        return Invoke-RestMethod -Method Get -Uri $Url -Headers @{ Authorization = "Bearer $Bearer" } -TimeoutSec 30
    }
    catch {
        return $null
    }
}

# 1. kubectl and its context.
if (-not (Get-Command $Kubectl -ErrorAction SilentlyContinue)) {
    Fail 'kubectl was not found. Nothing was changed.'
}
$ErrorActionPreference = 'Continue'
$context = & $Kubectl config current-context 2>$null
$contextCode = $LASTEXITCODE
$context = @($context)[0]
$ErrorActionPreference = 'Stop'
if ($contextCode -ne 0 -or -not $context) {
    Fail 'kubectl has no current context. Nothing was changed.'
}
Write-Output "kubectl context: $context"

# 2. The token, as a SecureString, so it is not shown while typing.
if (-not $Token) {
    $Token = Read-Host -Prompt 'Cloudflare API token (not shown)' -AsSecureString
}
$plain = $null
$bstr = [IntPtr]::Zero
try {
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($Token)
    $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
}
catch {
    Fail 'Could not read the token. Nothing was changed.'
}
finally {
    if ($bstr -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
$Token = $null
if ($plain) { $plain = $plain.Trim() }
if (-not $plain) {
    Fail 'No token was given. Nothing was changed.'
}

# 3. Cloudflare must say that the token is active and sees exactly this one zone.
$verify = Invoke-Cloudflare "$ApiBase/user/tokens/verify" $plain
if (-not $verify -or $verify.success -ne $true -or -not $verify.result -or $verify.result.status -ne 'active') {
    $plain = $null
    Fail 'Cloudflare does not accept the token: it is wrong, expired or revoked. Nothing was changed.'
}
# No name filter on purpose: a filter would hide the other zones the token sees.
$zones = Invoke-Cloudflare "$ApiBase/zones" $plain
if (-not $zones -or $zones.success -ne $true) {
    $plain = $null
    Fail 'Cloudflare did not list the zones of the token. Give it Zone / Zone / Read for crimsonbadger.org. Nothing was changed.'
}
$found = @($zones.result)
$total = $found.Count
if ($zones.result_info -and $null -ne $zones.result_info.total_count) { $total = [int]$zones.result_info.total_count }
if ($total -gt 1 -or $found.Count -gt 1) {
    $plain = $null
    Fail "The token sees more than one zone. Its scope is too wide: make a new token for the zone $zoneName only. Nothing was changed."
}
if ($found.Count -ne 1 -or $found[0].name -ne $zoneName) {
    $plain = $null
    Fail "The token doesn't see the zone $zoneName. Give it Zone / Zone / Read for that zone. Nothing was changed."
}
Write-Output "Cloudflare: the token is active and sees the zone $zoneName."

# 4. The namespace.
if ((Invoke-Kubectl @('get', 'namespace', $namespace)) -ne 0) {
    if ((Invoke-Kubectl @('create', 'namespace', $namespace)) -ne 0) {
        $plain = $null
        Fail "kubectl could not create the namespace $namespace. Nothing was changed."
    }
}

# 5. The Secret. The text holds the token, so it is only piped to kubectl and
#    never printed. `apply -n` sets the namespace. Server-side, because the
#    normal apply copies the whole Secret into an annotation that anyone can read.
$data = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($plain))
$plain = $null
$secret = [ordered]@{
    apiVersion = 'v1'
    kind       = 'Secret'
    metadata   = [ordered]@{ name = $secretName }
    type       = 'Opaque'
    data       = [ordered]@{ $secretKey = $data }
}
$json = $secret | ConvertTo-Json -Depth 5 -Compress
$data = $null
$secret = $null
$code = Invoke-Kubectl @('apply', '--server-side', '--force-conflicts', '--field-manager=new-token', '-n', $namespace, '-f', '-') @($json)
$json = $null
if ($code -ne 0) {
    Fail "kubectl could not apply the Secret in $namespace. Any earlier Secret is unchanged. Run the script again."
}

Write-Output "Secret $secretName is set in $namespace."
Write-Output 'The token is not kept anywhere on this PC.'
