# Places API (New) Autocomplete diagnostic.
# ASCII only on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI (CP932)
# when there is no BOM, which corrupts UTF-8 Japanese text and breaks parsing.
#
# Usage:  .\test-places-key.ps1
# Prints the FULL response body on failure. PowerShell 5.1 often leaves
# $_.ErrorDetails empty, so the body is read straight off the response stream.

$key = Read-Host "Paste your API key"
$referer = Read-Host "Site URL (press Enter for https://kazuhiko0621-ship-it.github.io/weekly-menu-app/)"
if ([string]::IsNullOrWhiteSpace($referer)) {
  $referer = "https://kazuhiko0621-ship-it.github.io/weekly-menu-app/"
}

# ASCII query; Places still resolves this fine with regionCode jp.
$body = '{"input":"starbucks","languageCode":"ja","regionCode":"jp"}'
$mask = "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat"

function Read-ErrorBody($err) {
  # 1) ErrorDetails when PowerShell bothered to fill it in
  if ($err.ErrorDetails -and $err.ErrorDetails.Message) {
    return $err.ErrorDetails.Message
  }
  # 2) Otherwise read the raw response stream
  try {
    $resp = $err.Exception.Response
    if ($resp) {
      $stream = $resp.GetResponseStream()
      $stream.Position = 0
      $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
      $text = $reader.ReadToEnd()
      $reader.Close()
      if ($text) { return $text }
    }
  } catch {
    # fall through
  }
  return "(empty response body)"
}

function Invoke-PlacesTest($label, $headers) {
  Write-Host ""
  Write-Host "===== $label =====" -ForegroundColor Cyan
  try {
    $res = Invoke-RestMethod -Method Post `
      -Uri "https://places.googleapis.com/v1/places:autocomplete" `
      -Headers $headers -Body $body -ErrorAction Stop
    $count = 0
    if ($res.suggestions) { $count = $res.suggestions.Count }
    Write-Host "OK - $count suggestion(s)" -ForegroundColor Green
    if ($count -gt 0) {
      Write-Host ("first: " + $res.suggestions[0].placePrediction.structuredFormat.mainText.text)
    }
  } catch {
    $status = $null
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    Write-Host "FAILED - HTTP $status" -ForegroundColor Red
    Write-Host "--- response body ---" -ForegroundColor Yellow
    Write-Host (Read-ErrorBody $_)
  }
}

# 1) With Referer: same conditions as the browser.
Invoke-PlacesTest "1) With Referer (same as browser)" @{
  "X-Goog-Api-Key"   = $key
  "Content-Type"     = "application/json"
  "Referer"          = $referer
  "X-Goog-FieldMask" = $mask
}

# 2) Without Referer: reveals whether a referrer restriction is in force.
Invoke-PlacesTest "2) Without Referer (checks referrer restriction)" @{
  "X-Goog-Api-Key"   = $key
  "Content-Type"     = "application/json"
  "X-Goog-FieldMask" = $mask
}

# 3) Same call via curl.exe (built into Windows 10/11). Independent of
#    PowerShell error handling, so it always shows the real body.
$curl = Get-Command curl.exe -ErrorAction SilentlyContinue
if ($curl) {
  Write-Host ""
  Write-Host "===== 3) curl.exe (raw, with headers) =====" -ForegroundColor Cyan
  $tmp = Join-Path $env:TEMP "places-body.json"
  [System.IO.File]::WriteAllText($tmp, $body, (New-Object System.Text.UTF8Encoding($false)))
  & curl.exe -s -i -X POST "https://places.googleapis.com/v1/places:autocomplete" `
    -H "Content-Type: application/json" `
    -H "X-Goog-Api-Key: $key" `
    -H "X-Goog-FieldMask: $mask" `
    -H "Referer: $referer" `
    -d "@$tmp"
  Remove-Item $tmp -ErrorAction SilentlyContinue
  Write-Host ""
}

Write-Host ""
Write-Host "The value of details[].reason in the response body is the cause." -ForegroundColor Cyan
