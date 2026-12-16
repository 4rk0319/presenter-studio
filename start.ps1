param(
  [int]$Port = 18733,
  [string]$Project = ""
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$SelectedPort = $Port

# Prefer a stable port so localStorage / IndexedDB origin stays consistent;
# fall back to an ephemeral free port only if occupied.
for ($i = 0; $i -lt 10; $i++) {
  $candidate = $Port + $i
  $listener = $null
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $candidate)
    $listener.Start()
    $listener.Stop()
    $SelectedPort = $candidate
    break
  } catch {
    if ($listener) { try { $listener.Stop() } catch {} }
    if ($i -eq 9) {
      $tmp = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
      $tmp.Start()
      $SelectedPort = $tmp.LocalEndpoint.Port
      $tmp.Stop()
    }
  }
}

$Url = "http://127.0.0.1:$SelectedPort/"
if ($Project) {
  $Url += "?project=$([uri]::EscapeDataString($Project))"
}

Write-Host "Presenter Studio starting at $Url"
Write-Host "Press Ctrl+C to stop."
python -m http.server $SelectedPort --bind 127.0.0.1 --directory "$Root"
