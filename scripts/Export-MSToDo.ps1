<#
.SYNOPSIS
    Exports everything from Microsoft To Do (lists, tasks, steps, notes, dates, reminders,
    repeat rules, categories, links and attached files) to one JSON file that TaskDock imports.

.DESCRIPTION
    Uses Microsoft Graph with device-code sign-in and the read-only Tasks.Read permission.
    Works in Windows PowerShell 5.1 and PowerShell 7+. No modules required.

    You need an Application (client) ID — see README "Import from Microsoft To Do" (2 minutes, free).

.EXAMPLE
    .\Export-MSToDo.ps1 -ClientId 11111111-2222-3333-4444-555555555555
    .\Export-MSToDo.ps1 -ClientId <id> -Tenant consumers -OutFile D:\Backups\todo.json -SkipAttachments
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidatePattern('^[0-9a-fA-F-]{36}$')] [string] $ClientId,
    [ValidateSet('common', 'consumers', 'organizations')] [string] $Tenant = 'common',
    [string] $OutFile = (Join-Path (Get-Location) ("MSToDo-export-{0:yyyyMMdd-HHmmss}.json" -f (Get-Date))),
    [switch] $SkipAttachments
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$graph = 'https://graph.microsoft.com/v1.0'

# ---- sign in (device code) ----
$dc = Invoke-RestMethod -Method Post -Uri "https://login.microsoftonline.com/$Tenant/oauth2/v2.0/devicecode" `
    -Body @{ client_id = $ClientId; scope = 'Tasks.Read offline_access' }
Write-Host ''
Write-Host $dc.message -ForegroundColor Cyan
try { Set-Clipboard -Value $dc.user_code; Write-Host '(code copied to clipboard)' -ForegroundColor DarkGray } catch { }
try { Start-Process $dc.verification_uri } catch { }

$token = $null
$interval = [int]$dc.interval
$deadline = (Get-Date).AddSeconds([int]$dc.expires_in)
while (-not $token) {
    if ((Get-Date) -gt $deadline) { throw 'Sign-in code expired. Run the script again.' }
    Start-Sleep -Seconds $interval
    try {
        $t = Invoke-RestMethod -Method Post -Uri "https://login.microsoftonline.com/$Tenant/oauth2/v2.0/token" -Body @{
            grant_type = 'urn:ietf:params:oauth:grant-type:device_code'; client_id = $ClientId; device_code = $dc.device_code }
        $token = $t.access_token
    } catch {
        $err = $null
        try { $err = ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch { }
        if ($err -eq 'slow_down') { $interval += 5 }
        elseif ($err -ne 'authorization_pending') { throw }
    }
}
Write-Host 'Signed in. Reading your To Do data...' -ForegroundColor Green

$headers = @{ Authorization = "Bearer $token"; Prefer = 'outlook.timezone="UTC"' }

function Invoke-Graph([string] $Uri) {
    for ($i = 0; $i -lt 6; $i++) {
        try { return Invoke-RestMethod -Uri $Uri -Headers $headers }
        catch {
            $code = 0; try { $code = [int]$_.Exception.Response.StatusCode } catch { }
            if ($code -in 429, 503, 504) {
                $wait = 2 * [math]::Pow(2, $i)
                try { $ra = $_.Exception.Response.Headers['Retry-After']; if ($ra) { $wait = [int]$ra } } catch { }
                Write-Host "  throttled, waiting $wait s" -ForegroundColor DarkYellow
                Start-Sleep -Seconds $wait
            } else { throw }
        }
    }
    throw "Microsoft Graph kept throttling: $Uri"
}
function Get-All([string] $Uri) {
    $items = New-Object System.Collections.ArrayList
    while ($Uri) {
        $page = Invoke-Graph $Uri
        if ($page.value) { [void]$items.AddRange(@($page.value)) }
        $Uri = $page.'@odata.nextLink'
    }
    return ,$items
}

$lists = Get-All "$graph/me/todo/lists"
$n = 0; $taskTotal = 0
foreach ($l in $lists) {
    $n++
    Write-Progress -Activity 'Exporting Microsoft To Do' -Status $l.displayName -PercentComplete ([int](100 * $n / [math]::Max(1, $lists.Count)))
    try {
        $tasks = Get-All "$graph/me/todo/lists/$($l.id)/tasks?`$top=100&`$expand=checklistItems,linkedResources"
    } catch {
        $tasks = Get-All "$graph/me/todo/lists/$($l.id)/tasks?`$top=100"
        foreach ($t in $tasks) {
            $t | Add-Member -NotePropertyName checklistItems -NotePropertyValue (Get-All "$graph/me/todo/lists/$($l.id)/tasks/$($t.id)/checklistItems") -Force
        }
    }
    if (-not $SkipAttachments) {
        foreach ($t in $tasks) {
            if ($t.hasAttachments) {
                $atts = Get-All "$graph/me/todo/lists/$($l.id)/tasks/$($t.id)/attachments"
                foreach ($a in $atts) {
                    if (-not $a.contentBytes) {
                        $full = Invoke-Graph "$graph/me/todo/lists/$($l.id)/tasks/$($t.id)/attachments/$($a.id)"
                        $a | Add-Member -NotePropertyName contentBytes -NotePropertyValue $full.contentBytes -Force
                    }
                }
                $t | Add-Member -NotePropertyName attachments -NotePropertyValue $atts -Force
            }
        }
    }
    $l | Add-Member -NotePropertyName tasks -NotePropertyValue $tasks -Force
    $taskTotal += $tasks.Count
    Write-Host ("  {0,-40} {1,5} tasks" -f $l.displayName, $tasks.Count)
}
Write-Progress -Activity 'Exporting Microsoft To Do' -Completed

$export = [ordered]@{
    source     = 'microsoft-todo-graph'
    exportedAt = (Get-Date).ToUniversalTime().ToString('o')
    lists      = $lists
}
$json = $export | ConvertTo-Json -Depth 30 -Compress
[IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host ''
Write-Host ("Exported {0} lists and {1} tasks to {2}" -f $lists.Count, $taskTotal, $OutFile) -ForegroundColor Green
Write-Host 'Import it in TaskDock: Settings > Import & export > Choose file.'
