param(
  [string]$OncePath = "",
  [switch]$List,
  [switch]$Watch
)

$ErrorActionPreference = "Stop"

function Normalize-Guid([string]$deviceId) {
  if ($deviceId -match '\{([0-9a-fA-F-]+)\}') {
    return $matches[1].ToUpperInvariant()
  }
  return $deviceId
}

function To-VolumeResult($vol) {
  $mount = $vol.DriveLetter
  if (-not $mount -and $vol.Name) { $mount = $vol.Name.TrimEnd('\') }
  if ($mount -and $mount.Length -eq 2 -and $mount[1] -eq ':') { $mount = "$mount\" }
  [pscustomobject]@{
    volumeId      = (Normalize-Guid $vol.DeviceID)
    displayName   = $(if ($vol.Label) { $vol.Label } elseif ($mount) { $mount } else { "Windows Volume" })
    fsType        = $(if ($vol.FileSystem) { $vol.FileSystem.ToLowerInvariant() } else { "ntfs" })
    isExternal    = ($vol.DriveType -eq 2)
    isReadOnly    = $false
    lastMountPath = $mount
    totalBytes    = $(if ($vol.Capacity) { [int64]$vol.Capacity } else { $null })
  }
}

if ($OncePath) {
  $full = [System.IO.Path]::GetFullPath($OncePath)
  $root = [System.IO.Path]::GetPathRoot($full).TrimEnd('\')
  $vol = Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq $root } | Select-Object -First 1
  if (-not $vol) {
    $vol = Get-CimInstance Win32_Volume | Select-Object -First 1
  }
  Write-Output (To-VolumeResult $vol | ConvertTo-Json -Compress)
  exit 0
}

if ($List) {
  $vols = @(Get-CimInstance Win32_Volume | Where-Object { $_.DriveType -in 2, 3 } | ForEach-Object { To-VolumeResult $_ })
  Write-Output (ConvertTo-Json -InputObject $vols -Compress)
  exit 0
}

if ($Watch) {
  Register-WmiEvent -ClassName Win32_VolumeChangeEvent -SourceIdentifier GPhotosVolWatch | Out-Null
  while ($true) {
    $ev = Wait-Event -SourceIdentifier GPhotosVolWatch -Timeout 2
    if ($ev) {
      $drive = $ev.SourceEventArgs.NewEvent.DriveName
      $evType = [int]$ev.SourceEventArgs.NewEvent.EventType
      Remove-Event -EventIdentifier $ev.EventIdentifier
      $vol = Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq $drive } | Select-Object -First 1
      if ($evType -eq 2 -and $vol) {
        $payload = [pscustomobject]@{
          event = "volume"
          data  = [pscustomobject]@{ kind = "appeared"; volume = (To-VolumeResult $vol) }
        }
        Write-Output ($payload | ConvertTo-Json -Depth 5 -Compress)
      } elseif ($evType -eq 3) {
        $payload = [pscustomobject]@{
          event = "volume"
          data  = [pscustomobject]@{
            kind   = "disappeared"
            volume = [pscustomobject]@{
              volumeId      = $drive
              displayName   = $drive
              fsType        = "unknown"
              isExternal    = $true
              isReadOnly    = $false
              lastMountPath = "$drive\"
              totalBytes    = $null
            }
          }
        }
        Write-Output ($payload | ConvertTo-Json -Depth 5 -Compress)
      }
    }
  }
}
