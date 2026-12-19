# Usage: ./scripts/setup-hymt3.ps1
# Downloads the official model and creates a local alias with its correct chat template.
$ErrorActionPreference = 'Stop'
$file = 'Hy-MT3-1.8B-Q4_K_M.gguf'
$sha = 'bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942'
$blob = "http://127.0.0.1:11434/api/blobs/sha256:$sha"
try {
    $null = Invoke-WebRequest -Method Head -Uri $blob -UseBasicParsing -TimeoutSec 5 -MaximumRedirection 0
} catch {
    if ([int]$_.Exception.Response.StatusCode -ne 404) { throw }
    $tmp = [IO.Path]::GetTempFileName()
    try {
        $url = "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/$file"
        Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
        if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne $sha) {
            throw 'Hy-MT3 SHA-256 verification failed'
        }
        $null = Invoke-WebRequest -Method Post -Uri $blob -InFile $tmp -UseBasicParsing -MaximumRedirection 0 -ContentType 'application/octet-stream'
    } finally {
        Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}
$template = '<｜hy_begin▁of▁sentence｜>{{ range .Messages }}{{ if eq .Role "system" }}{{ .Content }}<｜hy_place▁holder▁no▁3｜>{{ else if eq .Role "user" }}<｜hy_User｜>{{ .Content }}{{ else if eq .Role "assistant" }}<｜hy_Assistant｜>{{ .Content }}<｜hy_place▁holder▁no▁2｜>{{ end }}{{ end }}<｜hy_Assistant｜>'
$payload = @{
    model = 'nassav-hymt3:1.8b-q4'
    files = @{ $file = "sha256:$sha" }
    template = $template
    parameters = @{ stop = @('<｜hy_place▁holder▁no▁2｜>', '<｜hy_place▁holder▁no▁8｜>') }
    stream = $false
} | ConvertTo-Json -Depth 5
$result = Invoke-RestMethod 'http://127.0.0.1:11434/api/create' -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -ContentType 'application/json' -TimeoutSec 180
if ($result.status -ne 'success') { throw 'Cannot create subtitle translation alias' }
Write-Output 'Ready: nassav-hymt3:1.8b-q4'
