# Compiled into the daemon. The private pipe carries JSON, never executable text.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$encoding = [Text.UTF8Encoding]::new($false, $true)
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $encoding)
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $encoding)
$writer.AutoFlush = $true

function Send-AnimaReply($message) {
    $writer.WriteLine((ConvertTo-Json -InputObject $message -Compress -Depth 8))
}

function Read-AnimaRequest {
    $line = $reader.ReadLine()
    if ($null -eq $line -or $line.Length -gt 8192) { throw 'closed pipe' }
    ConvertFrom-Json -InputObject $line
}

function Stop-AnimaWorker([string]$kind) {
    Send-AnimaReply @{kind=$kind}
    exit 0
}

function ConvertTo-AnimaLabel([string]$text) {
    $text -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]',' '
}

function Get-AnimaCandidate([Diagnostics.Process]$program) {
    if ($program.SessionId -ne $localSession -or $program.Id -eq $PID) { return }
    $handle = $program.MainWindowHandle.ToInt64()
    if ($handle -eq 0) { return }
    $title = $program.MainWindowTitle
    if ([string]::IsNullOrWhiteSpace($title) -or $title.Length -gt 256 -or
        $program.ProcessName.Length -gt 256) { return }
    [ordered]@{
        handle=$handle; processId=$program.Id; started=[string]$program.StartTime.ToUniversalTime().Ticks
        application=$program.ProcessName; title=(ConvertTo-AnimaLabel $title)
    }
}

# Only the owner sees the choices. No list of other windows enters the wire protocol.
function Select-AnimaWindow {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = [Windows.Forms.Form]::new()
    try {
        $form.Text = 'Anima  |  Share one window'
        $form.StartPosition = 'CenterScreen'
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.MinimizeBox = $false
        $form.TopMost = $true
        $form.ClientSize = [Drawing.Size]::new(660,370)
        $notice = [Windows.Forms.Label]::new()
        $notice.SetBounds(16,16,628,52)
        $notice.Text = 'Anima will share visible labels and field values from this window with your model and save them in chat. Pick a non-sensitive window. You must approve each action separately.'
        $choices = [Windows.Forms.ListBox]::new()
        $choices.SetBounds(16,70,628,230)
        $choices.HorizontalScrollbar = $true
        $items = [Collections.Generic.List[object]]::new()
        foreach ($program in [Diagnostics.Process]::GetProcesses()) {
            try {
                $item = Get-AnimaCandidate $program
                if ($null -ne $item) {
                    $items.Add($item)
                    [void]$choices.Items.Add(('{0} (PID {1})  |  {2}' -f $item.application,$item.processId,$item.title))
                }
            } catch {
                # A process that exited or cannot be inspected is not selectable.
            } finally { $program.Dispose() }
        }
        if ($items.Count -eq 0) { return }
        $choices.SelectedIndex = -1
        $share = [Windows.Forms.Button]::new()
        $share.SetBounds(410,315,128,36)
        $share.Text = 'Share this window'
        $share.DialogResult = 'OK'
        $share.Enabled = $false
        $choices.add_SelectedIndexChanged({ $share.Enabled = $choices.SelectedIndex -ge 0 })
        $cancel = [Windows.Forms.Button]::new()
        $cancel.SetBounds(546,315,98,36)
        $cancel.Text = 'Cancel'
        $cancel.DialogResult = 'Cancel'
        $form.CancelButton = $cancel
        $form.Controls.AddRange(@($notice,$choices,$share,$cancel))
        if ($form.ShowDialog() -eq 'OK' -and $choices.SelectedIndex -ge 0) {
            return $items[$choices.SelectedIndex]
        }
    } finally { $form.Dispose() }
}

function Get-AnimaRoot($window) {
    $program = [Diagnostics.Process]::GetProcessById($window.processId)
    try { $current = Get-AnimaCandidate $program } finally { $program.Dispose() }
    if ($null -eq $current -or $current.handle -ne $window.handle -or
        $current.started -cne $window.started -or $current.application -cne $window.application -or
        $current.title -cne $window.title) { Stop-AnimaWorker 'closed' }
    $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$current.handle))
    $id = $root.GetRuntimeId() -join '.'
    if (!$id -or ($window.runtimeId -and $id -cne $window.runtimeId) -or
        $root.Current.ProcessId -ne $current.processId -or $root.Current.IsOffscreen -or
        $root.Current.IsPassword -or !$root.Current.IsEnabled) { Stop-AnimaWorker 'closed' }
    $root
}

function Get-AnimaControl($node) {
    $details = $node.Current
    if ($details.ProcessId -ne $window.processId -or $details.IsOffscreen -or
        $details.IsPassword -or $details.ControlType -eq [Windows.Automation.ControlType]::Window) { return }
    $role = $details.ControlType.ProgrammaticName -replace '^ControlType\.',''
    if ($role -eq 'TitleBar') { return }
    # Generic provider fallbacks sometimes expose the text of a masked input as a pane name.
    $container = $role -in 'Pane','Custom','Group'
    if ($container -and $details.ClassName -match '(?i)edit|password|textbox') { return }
    if ($role -eq 'Edit') {
        $password = $node.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsPasswordProperty,$true)
        if ($password -isnot [bool] -or $password) { return }
    }
    $sensitive = '(?i)pass(word|code|phrase)|pin\s*(code|number)|(^|[^a-z])pin($|[^a-z])|credential|secret|token|api[\s_-]*key|(security|verification|recovery|authentication)[\s_-]*code|(credit|debit)[\s_-]*card|one[\s_-]*time|(^|[^a-z])(otp|cvv|cvc|2fa|mfa)($|[^a-z])'
    $name = ConvertTo-AnimaLabel $details.Name
    if ($name -match $sensitive -or $details.AutomationId -match $sensitive -or
        $details.ClassName -match $sensitive) { return }
    $id = $node.GetRuntimeId() -join '.'
    if (!$id -or $id.Length -gt 160 -or $name.Length -gt 256) { return }
    if ($container) { $name = '' }
    $pattern = $null
    $invoke = !$container -and $role -ne 'Edit' -and $details.IsEnabled -and $node.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)
    $edit = $false
    $value = $null
    if ($role -eq 'Edit') {
        if ($node.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) {
            $value = [string]$pattern.Current.Value
            if ($value.Length -gt 512 -or $value -match '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]') { return }
            # WPF exposes multiline text as Edit with ValuePattern even for an empty document.
            # The standard native EDIT proxy distinguishes multiline controls as Document.
            $nativeEdit = $details.NativeWindowHandle -ne 0 -and (
                ($details.FrameworkId -eq 'Win32' -and $details.ClassName -eq 'Edit') -or
                ($details.FrameworkId -eq 'WinForm' -and $details.ClassName -match '^WindowsForms\d+\.EDIT\.app\.')
            )
            $edit = $nativeEdit -and $details.IsEnabled -and !$pattern.Current.IsReadOnly
        }
    }
    $entry = [ordered]@{runtimeId=$id;role=$role;name=$name;value=$value;canInvoke=$invoke;canEdit=$edit}
    if ($node.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) {
        $entry['toggleState'] = [string]$pattern.Current.ToggleState
    }
    if ($node.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)) {
        $entry['isSelected'] = [bool]$pattern.Current.IsSelected
    }
    $entry
}

function Read-AnimaChildren($parent, [int]$depth) {
    if ($depth -gt 12) { $scan.truncated = $true; return }
    $node = $walker.GetFirstChild($parent)
    while ($null -ne $node) {
        $scan.visited++
        if ($scan.visited -gt 192 -or $controls.Count -ge 96) { $scan.truncated = $true; return }
        $entry = Get-AnimaControl $node
        if ($null -ne $entry) {
            # Leave room for the window, token and wrapper in the daemon's 16 KiB inline result.
            $json = ConvertTo-Json -InputObject $entry -Compress
            $scan.bytes += $encoding.GetByteCount((ConvertTo-Json -InputObject $json -Compress))
            if ($scan.bytes -gt 10000) { $scan.truncated = $true; return }
            $controls.Add($entry)
            $nodes.Add($node)
            Read-AnimaChildren $node ($depth + 1)
            if ($scan.truncated) { return }
        }
        $node = $walker.GetNextSibling($node)
    }
}

try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    # Load the signed .NET accessibility proxies before inspecting any controls.
    $null = [Windows.Automation.AutomationElement]::RootElement
    $providers = [Reflection.AssemblyName]::new('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
    [Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers)
    $localSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $window = Read-AnimaRequest
    if ($null -eq $window) {
        $window = Select-AnimaWindow
        if ($null -eq $window) { Stop-AnimaWorker 'closed' }
        $window.runtimeId = (Get-AnimaRoot $window).GetRuntimeId() -join '.'
    }
    $null = Get-AnimaRoot $window
    Send-AnimaReply @{kind='selected';window=$window}
    if ((Read-AnimaRequest) -cne 'read') { Stop-AnimaWorker 'closed' }
    $root = Get-AnimaRoot $window
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    $nodes = [Collections.Generic.List[object]]::new()
    $controls = [Collections.Generic.List[object]]::new()
    $scan = @{visited=0;bytes=0;truncated=$false}
    Read-AnimaChildren $root 1
    $null = Get-AnimaRoot $window
    Send-AnimaReply @{kind='observed';snapshot=@{window=$window;controls=$controls.ToArray();truncated=$scan.truncated}}
    $action = Read-AnimaRequest
    if ($null -eq $action) { exit 0 }
    $index = [int]$action.index
    if ($index -lt 0 -or $index -ge $nodes.Count) { Stop-AnimaWorker 'stale' }
    $root = Get-AnimaRoot $window
    $node = $nodes[$index]
    $ancestor = $walker.GetParent($node)
    for ($level = 0; $level -lt 12; $level++) {
        if ($null -eq $ancestor) { Stop-AnimaWorker 'stale' }
        if ([Windows.Automation.Automation]::Compare($ancestor,$root)) { break }
        if ($null -eq (Get-AnimaControl $ancestor)) { Stop-AnimaWorker 'stale' }
        $ancestor = $walker.GetParent($ancestor)
    }
    if ($level -ge 12) { Stop-AnimaWorker 'stale' }
    $fresh = Get-AnimaControl $node
    if ($null -eq $fresh -or
        (ConvertTo-Json $fresh -Compress) -cne (ConvertTo-Json $controls[$index] -Compress)) {
        Stop-AnimaWorker 'stale'
    }
    if ($null -eq $action.value -and $fresh.canInvoke) {
        $node.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    } elseif ($null -ne $action.value -and $fresh.canEdit) {
        $node.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue([string]$action.value)
    } else { Stop-AnimaWorker 'stale' }
    Send-AnimaReply @{kind='accepted'}
} catch {
    Stop-AnimaWorker 'unavailable'
}
