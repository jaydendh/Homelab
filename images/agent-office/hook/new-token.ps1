# Makes a new agent office token and sets it as the Secret of the office.
#
#   1. Checks that kubectl is there and has a context, prints the name of that
#      context (so you notice if it is another cluster), and creates the
#      namespace agent-office if it is missing. Nothing is changed before this
#      has worked.
#   2. Makes 32 random bytes as hex. Normally they exist only in memory: the
#      script writes no file at all.
#   3. Creates or replaces the Secret agent-office-token (key OFFICE_TOKEN) in
#      the namespaces agent-office and claude-code. It builds the Secret text
#      itself and pipes it to `kubectl apply --server-side -n <namespace> -f -`.
#      Server-side apply keeps no copy of the Secret in an annotation. Earlier
#      versions used client-side apply, which left the token in the annotation
#      last-applied-configuration (shown by `kubectl describe` and Headlamp), so
#      the script removes that annotation too.
#   4. Only with -KeepOnThisPc, once both Secrets are set, the token is also
#      written to ~/.claude/agent-office/token (a file only you can read), for a
#      machine that reports to the office. Without the switch no token stays on
#      this PC, and a token file from an earlier run is not touched, but the
#      script says that it is there and is no longer valid.
#
# If the second Secret fails, the first one already has the new token and the
# two don't match: run the script again, it makes a new token and sets both.
#
# It never shows the token, also not in an error. Windows PowerShell 5.1.
#
# Run it:  powershell -ExecutionPolicy Bypass -File new-token.ps1
# Afterwards only the agent-office pod needs a restart to pick up the new
# token (it reads it at start-up). The Claude pod reads the mounted file on
# every event and Kubernetes refreshes it by itself, so restarting it would end
# the open chat for nothing. Running the script on a second machine makes yet
# another token and locks out the first one: run it once, with -KeepOnThisPc,
# and copy that file to every machine that reports.

[CmdletBinding()]
param(
    # Where the token file goes. The default is the folder the hook script uses.
    [string]$Directory = (Join-Path $HOME '.claude\agent-office'),
    # Keep the token as a file on this PC (the old behaviour). Without it the
    # token is only put into the two Secrets.
    [switch]$KeepOnThisPc
)

$ErrorActionPreference = 'Stop'

$secretName = 'agent-office-token'
$secretKey  = 'OFFICE_TOKEN'
$namespaces = @('agent-office', 'claude-code')
$tokenFile  = Join-Path $Directory 'token'
$newFile    = Join-Path $Directory 'token.new'   # only used with -KeepOnThisPc

function Fail([string]$message) {
    # Our own messages only: nothing from the token or from kubectl's output.
    if (Test-Path -LiteralPath $newFile) { Remove-Item -LiteralPath $newFile -Force -ErrorAction SilentlyContinue }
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
        $null = $InputLines | & kubectl @KubectlArgs 2>&1
    } else {
        $null = & kubectl @KubectlArgs 2>&1
    }
    return $LASTEXITCODE
}

# Only the current user may read the file: a new, protected access list with
# one rule. (Set-Acl fails on such a file for someone who isn't an administrator.)
function Lock-File([string]$path) {
    $sec = New-Object System.Security.AccessControl.FileSecurity
    $sec.SetAccessRuleProtection($true, $false)
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'Allow')))
    [System.IO.File]::SetAccessControl($path, $sec)
}

# 1. kubectl, its context and the namespace.
if (-not (Get-Command kubectl -ErrorAction SilentlyContinue)) {
    Fail 'kubectl was not found. Nothing was changed.'
}
$ErrorActionPreference = 'Continue'
$context = & kubectl config current-context 2>$null
$contextCode = $LASTEXITCODE
$context = @($context)[0]
$ErrorActionPreference = 'Stop'
if ($contextCode -ne 0 -or -not $context) {
    Fail 'kubectl has no current context. Nothing was changed.'
}
Write-Output "kubectl context: $context"
if ((Invoke-Kubectl @('get', 'namespace', 'agent-office')) -ne 0) {
    if ((Invoke-Kubectl @('create', 'namespace', 'agent-office')) -ne 0) {
        Fail 'kubectl could not create the namespace agent-office. Nothing was changed.'
    }
}

# 2. The new token. Only -KeepOnThisPc writes it to a file, and only after
#    both Secrets are set, so a killed script leaves no token on disk.
try {
    $bytes = New-Object byte[] 32
    $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $data = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($hex))
    $bytes = $null
}
catch {
    Fail 'Could not make a new token. Nothing was changed.'
}

# 3. The Secret in each namespace. The text holds the token, so it is only
#    piped to kubectl and never printed. `apply -n` sets the namespace.
#    Server-side apply, because client-side apply copies the whole Secret, token
#    included, into the annotation last-applied-configuration. Server-side apply
#    does not remove an old copy, so that annotation is removed after each apply.
$done = @()
foreach ($ns in $namespaces) {
    $yaml = @('apiVersion: v1', 'kind: Secret', 'metadata:', "  name: $secretName", 'type: Opaque', 'data:', "  ${secretKey}: $data")
    $code = Invoke-Kubectl @('apply', '--server-side', '--force-conflicts', '--field-manager=new-token', '-n', $ns, '-f', '-') $yaml
    $yaml = $null
    if ($code -ne 0) {
        $set = if ($done) { "The Secret in $($done -join ', ') already has the new token, so the two don't match." } else { 'No Secret was changed.' }
        Fail "kubectl could not apply the Secret in $ns. $set Run the script again: it makes a new token and sets both."
    }
    $done += $ns
    Write-Output "Secret $secretName is set in $ns."
    # A trailing minus removes the key. If the key is already gone that is fine.
    # A failure here (for example no right to annotate) does not stop the script,
    # the new token is already set, but it is said out loud.
    $annotation = 'kubectl.kubernetes.io/last-applied-configuration'
    if ((Invoke-Kubectl @('annotate', 'secret', $secretName, '-n', $ns, "$annotation-")) -ne 0) {
        Write-Warning "Could not remove the annotation $annotation from the Secret in $ns. Check it, see the README."
    }
}

# 4. Without -KeepOnThisPc nothing was written. With it, the token goes to the file now.
if (-not $KeepOnThisPc) {
    $hex = $null
    if (Test-Path -LiteralPath $tokenFile) {
        Write-Output "A token file from an earlier run is still at $tokenFile. It is no longer valid and was not touched."
    }
    Write-Output 'No token file was kept on this PC: the new token is only in the two Secrets.'
    exit 0
}
try {
    New-Item -ItemType Directory -Force -Path $Directory | Out-Null
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($newFile, '', $utf8)
    Lock-File $newFile
    [System.IO.File]::WriteAllText($newFile, $hex, $utf8)
    $hex = $null
    Move-Item -LiteralPath $newFile -Destination $tokenFile -Force
    Lock-File $tokenFile
}
catch {
    Fail 'The Secrets are set, but the token file could not be written. The Secrets have a token that no file has: run the script again.'
}

Write-Output "Token file: $tokenFile (kept on this PC, as asked with -KeepOnThisPc)."
