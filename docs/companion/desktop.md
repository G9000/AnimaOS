# Share a Windows desktop window

In a direct owner chat, Anima can read accessible controls in one window,
press a button or replace the text in a single-line field. You choose the window
on the machine running the daemon. Desktop access starts off, including with Full access.
Custom asks you to approve each read and action separately. If you explicitly
choose Unrestricted, Anima can read and interact with the window you share
for that turn without more prompts. The window picker still requires you.

## Try it with a test window

1. Open a non-sensitive Windows app with an ordinary form and a harmless test
   button. Close any sensitive content in that window. The model and chat
   history receive the window title, accessible labels and supported field values.
2. In the agent's permissions, choose **Custom**. Under **Windows desktop**,
   enable **Read a selected window**. Enable **Interact with window controls**
   only if the agent should press buttons or fill fields.
3. Start a direct chat without a selected browser. Ask Anima to read the test
   form, enter a short test value and check the result. Approve the read once.
   In the local **Share one window** dialog, select the app by its name, process
   ID and title. Choose **Share this window**. Only the local picker sees the
   list of other windows.
4. Check the target, action and proposed text before approving a change. A
   button can save, submit or send data. Approve a fresh read to verify the
   result. An accepted action alone cannot establish what the app did.

In the inbox, choose **Review request** to see the full desktop request and
its decision buttons. Opening the request leaves it pending. **Open chat**
takes you to the conversation if you need more context.

Choose **Deny** or cancel the picker to end sharing for that turn. Use **Stop**
to interrupt an active run. Turning off reading removes both desktop grants.
Revoking a grant prevents further use, but cannot undo an action already sent
to the app or erase prior chat history. If an action's outcome is uncertain,
check the app before attempting it again.

## What the tools can see and do

- `desktop_observe` takes no arguments. The first approved read opens the
  picker. Further reads in the same turn are pinned to that window. The picker
  offers titled main windows in the daemon's interactive Windows session.
- `desktop_act` uses the latest `observationId`, a visible `controlId` and an
  advertised action. `invoke` activates a control. `set_value` requires a
  `value` and replaces the whole field with up to 512 UTF-8 bytes. Every action
  spends the observation. Changed controls require a fresh read. A changed
  window identity or title ends sharing.
- Text replacement is limited to standard native Win32 and Windows Forms
  single-line edit controls. WPF fields and other controls whose line mode
  cannot be confirmed remain read-only, even when their text fits on one line.
- The live approval shows the exact proposed text. Saved tool calls, activity
  cards, action receipts and approval records omit the `value` argument's text.
  Text you put in a message or share through an approved read can still
  appear in chat history.
- Windows UI Automation supplies labels and control patterns. The worker
  sends no screenshots, global keystrokes, mouse coordinates or clipboard
  contents. It skips offscreen controls, separate windows, controls owned by
  other processes, password controls and common sensitive labels. Applications
  can expose private information under ordinary labels. Never select a window
  containing secrets, and handle sign-in yourself.
- Observations are bounded by size, tree depth and control count. A truncated
  read covers only part of the window. Custom-drawn controls, elevated apps,
  minimized windows and apps with incomplete accessibility support may be
  unavailable. App text is untrusted data.

The daemon requires local host execution, Windows PowerShell with .NET UI
Automation and a usable interactive desktop. Blocking **Runs commands** also
blocks desktop access. Desktop grants do not enable shell tools. Helpers,
scheduled tasks and runs with a selected browser cannot use these tools. Use
[browser work](browser-work.md) for websites and dedicated sign-in.

## Isolated Windows check

The opt-in test creates a temporary Windows desktop without switching away
from yours. The fixture checks the desktop's identity and refuses to create
controls on the input desktop. If Windows blocks private desktop creation,
the test fails without opening a window on your desktop.

The test supplies the disposable app's identity directly. It checks protected
fields, multiline Windows Forms and WPF fields, Unicode text entry, one WPF
button invocation, independent readback and rejection of stale requests.
The interactive window picker is outside this check.

Run the test from the checkout root on Windows.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib tools::desktop::tests::native::desktop_real_window_value_invoke_and_readback -- --ignored --exact
```
