# Check the actual UI thread before creating any controls, including the empty frame.
$ErrorActionPreference = 'Stop'
if ($env:ANIMA_TEST_DESKTOP -cnotmatch '^AnimaDesktopTest[0-9a-f]{32}$') { throw 'Missing isolated desktop.' }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DesktopFixtureGuard {
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder data, int size, out int needed);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr handle, int index, out int data, int size, out int needed);
    public static bool IsIsolated(string expected) {
        const int UOI_NAME = 2, UOI_IO = 6;
        IntPtr desktop = GetThreadDesktop(GetCurrentThreadId());
        var name = new StringBuilder(128);
        int needed, input;
        return desktop != IntPtr.Zero &&
            GetUserObjectInformation(desktop, UOI_NAME, name, name.Capacity * 2, out needed) &&
            name.ToString() == expected &&
            GetUserObjectInformation(desktop, UOI_IO, out input, sizeof(int), out needed) && input == 0;
    }
}
'@
if (![DesktopFixtureGuard]::IsIsolated($env:ANIMA_TEST_DESKTOP)) { throw 'Refusing to open on this desktop.' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -AssemblyName WindowsFormsIntegration, PresentationFramework, PresentationCore, WindowsBase
$form = [Windows.Forms.Form]::new()
$form.Text = 'Anima desktop acceptance ' + [Guid]::NewGuid().ToString('N')
$form.ClientSize = [Drawing.Size]::new(270,415)
$form.Opacity = 0
# Windows can attach an untitled input indicator to the first GUI process.
# Give it a separate process so it cannot become the test peer's main window.
if ($env:ANIMA_TEST_FRAME -eq '1') {
    $form.add_Shown({ [Console]::Out.WriteLine('ready'); [Console]::Out.Flush() })
    $expiry = [Windows.Forms.Timer]::new()
    $expiry.Interval = 90000
    $expiry.add_Tick({ $form.Close() })
    $expiry.Start()
    try { [Windows.Forms.Application]::Run($form) }
    finally { $expiry.Dispose(); $form.Dispose() }
    exit 0
}
$clicked = [Threading.EventWaitHandle]::OpenExisting($env:ANIMA_TEST_DESKTOP)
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
# The native button proxy can require a pointer on the input desktop. WPF
# exposes a real InvokePattern on the isolated desktop without pointer input.
$actionHost = [Windows.Forms.Integration.ElementHost]::new()
$apply = [Windows.Controls.Button]::new()
$apply.Content = 'Apply test field'
$actionHost.Child = $apply
$actionHost.SetBounds(15,75,180,30)
$apply.add_Click({
    $script:clicks++
    $status.Text = ('Saved {0} {1}' -f $script:clicks,$field.Text)
    $null = $clicked.Set()
})
$script:clicks = 0
$checkHost = [Windows.Forms.Integration.ElementHost]::new()
$check = [Windows.Controls.CheckBox]::new()
$check.Content = 'Include details'
$checkHost.Child = $check
$checkHost.SetBounds(15,375,210,28)
$form.Controls.AddRange(@($field,$private,$sensitive,$status,$actionHost,$credentialGroup,$notes,$hosted,$checkHost))
$toggle = [IO.Path]::Combine([IO.Path]::GetTempPath(), $env:ANIMA_TEST_DESKTOP + '.toggle')
$change = [Windows.Forms.Timer]::new()
$change.Interval = 50
$change.add_Tick({
    if ([IO.File]::Exists($toggle)) {
        $change.Stop()
        $check.IsChecked = $true
        [IO.File]::Delete($toggle)
    }
})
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
    $change.Start()
})
try { [Windows.Forms.Application]::Run($form) }
finally { $change.Dispose(); $timer.Dispose(); $form.Dispose(); $clicked.Dispose() }
