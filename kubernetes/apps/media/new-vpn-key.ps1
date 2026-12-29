# Puts the NordVPN WireGuard key into the cluster, for Gluetun in the qBittorrent pod.
#
#   1. Checks that kubectl is there and has a context, and prints the name of
#      that context (so you notice if it is another cluster).
#   2. Asks for a NordVPN access token. What you type is not shown.
#   3. Asks NordVPN for the WireGuard key of the account. Nothing is changed in
#      the cluster before this works.
#   4. Creates the namespace media if it is missing.
#   5. Creates or replaces the Secret vpn (key private-key) in the namespace media.
#
# The token and the key are in memory only: no file, no kubectl argument, no
# output. Windows PowerShell 5.1. Built like kubernetes/apps/https/new-token.ps1.
#
# Make the token first: my.nordaccount.com > NordVPN > Advanced settings >
# Get access token. A temporary one is enough, it is used only once.
#
# Run it:  powershell -ExecutionPolicy Bypass -File new-vpn-key.ps1
# To replace the key, run it again and delete the qBittorrent pod.

[CmdletBinding()]
param(
    # Only to test the script against a made-up NordVPN. The defaults are the real ones.
    [string]$ApiBase = 'https://api.nordvpn.com/v1',
    [string]$Kubectl = 'kubectl',
    # Only for the same tests, so nobody has to type. Without it the script asks.
    [System.Security.SecureString]$Token
)

$ErrorActionPreference = 'Stop'

$namespace  = 'media'
$secretName = 'vpn'
$secretKey  = 'private-key'

# Old Windows PowerShell may not use TLS 1.2 by default.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

function Fail([string]$message) {
    # Our own messages only: nothing from the token, from NordVPN or from kubectl's output.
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
    $Token = Read-Host -Prompt 'NordVPN access token (not shown)' -AsSecureString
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

# 3. The key. NordVPN takes the token as the password of the user "token".
$basic = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes("token:$plain"))
$plain = $null
$answer = $null
try {
    $answer = Invoke-RestMethod -Method Get -Uri "$ApiBase/users/services/credentials" -Headers @{ Authorization = "Basic $basic" } -TimeoutSec 30
}
catch { }   # the error text could hold more than we want to show
$basic = $null
if (-not $answer) {
    Fail 'NordVPN did not accept the token, or could not be reached. Make a new token and try again. Nothing was changed.'
}
$key = [string]$answer.nordlynx_private_key
$answer = $null
# A WireGuard key is 32 bytes, so 43 characters and one "=".
if ($key -notmatch '^[A-Za-z0-9+/]{43}=$') {
    $key = $null
    Fail 'NordVPN answered without a WireGuard key. Check that the NordVPN subscription is active. Nothing was changed.'
}
Write-Output 'NordVPN: got the WireGuard key.'

# 4. The namespace.
if ((Invoke-Kubectl @('get', 'namespace', $namespace)) -ne 0) {
    if ((Invoke-Kubectl @('create', 'namespace', $namespace)) -ne 0) {
        $key = $null
        Fail "kubectl could not create the namespace $namespace. Nothing was changed."
    }
}

# 5. The Secret. The text holds the key, so it is only piped to kubectl and
#    never printed. `apply -n` sets the namespace. Server-side, because the
#    normal apply copies the whole Secret into an annotation that anyone can read.
$data = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($key))
$key = $null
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
$code = Invoke-Kubectl @('apply', '--server-side', '--force-conflicts', '--field-manager=new-vpn-key', '-n', $namespace, '-f', '-') @($json)
$json = $null
if ($code -ne 0) {
    Fail "kubectl could not apply the Secret in $namespace. Any earlier Secret is unchanged. Run the script again."
}

Write-Output "Secret $secretName is set in $namespace."
Write-Output 'Neither the token nor the key is kept anywhere on this PC.'
