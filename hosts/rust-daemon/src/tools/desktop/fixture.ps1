# Isolated Windows acceptance peer. No desktop enumeration or user input.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -AssemblyName WindowsFormsIntegration, PresentationFramework, PresentationCore, WindowsBase
$form = [Windows.Forms.Form]::new()
$form.Text = 'Anima desktop acceptance ' + [Guid]::NewGuid().ToString('N')
$form.ClientSize = [Drawing.Size]::new(270,380)
$form.Opacity = 0
$field = [Windows.Forms.TextBox]::new()
$field.AccessibleName = 'Test field'
$field.Text = 'Initial'
$field.SetBounds(15,10,210,24)
$notes = [Windows.Forms.TextBox]::new()
$notes.Multiline = $true
$notes.AccessibleName = 'Multiline notes'
$notes.Text = 'Only one line'
$notes.SetBounds(15,260,210,50)
$hosted = [Windows.Forms.Integration.ElementHost]::new()
$hosted.SetBounds(15,315,210,50)
$document = [Windows.Controls.TextBox]::new()
$document.AcceptsReturn = $true
$document.Text = 'Still one line'
[Windows.Automation.AutomationProperties]::SetName($document,'WPF notes')
$hosted.Child = $document
$private = [Windows.Forms.TextBox]::new()
$private.UseSystemPasswordChar = $true
$private.AccessibleName = 'Hidden control sentinel'
$private.Text = 'Private sentinel'
$private.SetBounds(15,45,210,24)
$sensitive = [Windows.Forms.TextBox]::new()
$sensitive.AccessibleName = 'Verification code'
$sensitive.Text = 'Second sentinel'
$sensitive.SetBounds(15,150,210,24)
$credentialGroup = [Windows.Forms.GroupBox]::new()
$credentialGroup.Text = 'API key'
$credentialGroup.SetBounds(12,185,240,66)
$unguarded = [Windows.Forms.TextBox]::new()
$unguarded.Text = 'Grouped sentinel'
$unguarded.SetBounds(10,23,210,24)
$credentialGroup.Controls.Add($unguarded)
$status = [Windows.Forms.Label]::new()
$status.Text = 'Waiting'
$status.SetBounds(15,114,245,28)
$apply = [Windows.Forms.Button]::new()
$apply.Text = 'Apply test field'
$apply.SetBounds(15,75,180,30)
$apply.add_Click({
    $script:clicks++
    $status.Text = ('Saved {0} {1}' -f $script:clicks,$field.Text)
})
$script:clicks = 0
$form.Controls.AddRange(@($field,$private,$sensitive,$status,$apply,$credentialGroup,$notes,$hosted))
$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 60000
$timer.add_Tick({$form.Close()})
$form.add_Shown({
    $program = [Diagnostics.Process]::GetCurrentProcess()
    $target = [ordered]@{
        handle=$form.Handle.ToInt64(); processId=$PID; started=[string]$program.StartTime.ToUniversalTime().Ticks
        application=$program.ProcessName; title=$form.Text; runtimeId=('42.' + $form.Handle.ToInt32())
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $target -Compress))
    [Console]::Out.Flush()
    $timer.Start()
})
try { [Windows.Forms.Application]::Run($form) }
finally { $timer.Dispose(); $form.Dispose() }
