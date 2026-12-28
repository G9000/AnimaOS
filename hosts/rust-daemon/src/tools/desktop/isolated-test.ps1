# The test and both UI Automation processes must share a desktop that never receives input.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class IsolatedDesktopTest {
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo {
        public int size;
        public IntPtr reserved;
        [MarshalAs(UnmanagedType.LPWStr)] public string desktop;
        public IntPtr title;
        public int x, y, width, height, columns, rows, attributes, flags;
        public short show, reservedLength;
        public IntPtr reservedBytes, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public int processId, threadId;
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, int access, IntPtr security);
    [DllImport("user32.dll")]
    static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string exe, StringBuilder command, IntPtr processAttrs, IntPtr threadAttrs,
        bool inheritHandles, int flags, IntPtr environment, IntPtr cwd, ref StartupInfo info, out ProcessInfo child);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern int WaitForSingleObject(IntPtr handle, int timeout);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr handle, out int code);
    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr handle, int code);

    public static void Run(string desktop, string exe, string test) {
        const int GENERIC_ALL = 0x10000000, CREATE_NO_WINDOW = 0x08000000;
        var handle = CreateDesktop(desktop, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
        if (handle == IntPtr.Zero) throw new Win32Exception();
        try {
            var startup = new StartupInfo { size = Marshal.SizeOf(typeof(StartupInfo)), desktop = desktop };
            var command = new StringBuilder("\"" + exe + "\" --ignored --exact " + test);
            ProcessInfo child;
            if (!CreateProcess(exe, command, IntPtr.Zero, IntPtr.Zero, false, CREATE_NO_WINDOW,
                    IntPtr.Zero, IntPtr.Zero, ref startup, out child)) throw new Win32Exception();
            CloseHandle(child.thread);
            try {
                if (WaitForSingleObject(child.process, 100000) != 0) {
                    TerminateProcess(child.process, 1);
                    throw new TimeoutException("Isolated desktop test timed out.");
                }
                int status;
                if (!GetExitCodeProcess(child.process, out status)) throw new Win32Exception();
                if (status != 0) throw new Exception("Isolated desktop test failed with exit code " + status);
            } finally { CloseHandle(child.process); }
        } finally { CloseDesktop(handle); }
    }
}
'@
$env:ANIMA_TEST_DESKTOP = 'AnimaDesktopTest' + [Guid]::NewGuid().ToString('N')
$clicked = [Threading.EventWaitHandle]::new($false, [Threading.EventResetMode]::ManualReset, $env:ANIMA_TEST_DESKTOP)
try {
    [IsolatedDesktopTest]::Run($env:ANIMA_TEST_DESKTOP, $env:ANIMA_TEST_EXE, $env:ANIMA_TEST_CASE)
    if (!$clicked.WaitOne(0)) { throw 'The isolated test did not exercise the button.' }
} finally { $clicked.Dispose() }
