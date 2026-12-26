# First reply onboarding

**Goal:** a new owner reaches a working conversation in two short steps, and the
agent speaks first.

**Why:** setup asks for personality, memory, permissions, voice and microphone
before the owner has seen the agent do anything. It never checks that the chosen
model replies, and it ends in an empty chat.

## The flow

1. **Where should I work?** Folder and permissions on one screen, with the
   recommended defaults filled in. A folder with a saved workspace offers to
   resume it here.
2. **Choose a model.** Local servers that are running are listed with their
   models. Create workspace sends one real request and only continues after a
   reply. A failure says what to fix and keeps every choice.
3. **Chat.** The agent greets the owner and asks what they want help with. Below
   the greeting, optional offers can be dismissed: start at login, connect
   Telegram, and personalize.

Name, picture, personality, voice and M.O.T.H.E.R pairing move out of setup.
They stay available in chat or Settings.

## Tickets

Project: **First reply onboarding**

### 1. Test the chosen AI with a real reply

`POST /api/providers/{provider}/test` and `GET /api/providers/local`, with client
methods `testProvider` and `localProviders`.

- A rejected key, a stopped server, an unknown model, a used-up quota and a
  timeout each give one plain sentence.
- A test never changes saved keys, creates an agent or writes history.

### 2. Let a new agent open its own conversation

`POST /api/agents/{agent_id}/welcome`, with client method `welcomeAgent`.

- The greeting is the first message. No invented owner message appears in the
  chat, history or an export.
- It happens once, survives a restart and can be retried after a failure.
- For the next three owner turns the agent does real requests first and saves
  only what the owner clearly tells it.

### 3. Turn start at login on or off from the console

`PUT /api/system/autostart`, with client method `setAutostart`.

- The tray, console and `anima autostart` always agree.
- Setup never turns it on by itself. Running work is not interrupted.

### 4. Follow the existing Phosphor onboarding design

Use `design/phosphor/references/anima-onboarding-flow.html` and its storyboard.
No Pen file is needed.

- Permissions are one row, because the prototype's three access rows do not match
  the real permission modes.
- The checking and failed states for the real model test are added to the design.

### 5. Build the two-step setup

Blocked by 1 and 4.

- `CompanionSetup` has two steps. Adding another agent keeps working in its panel.
- Going back never loses a choice. A changed provider, model or key is tested
  again.
- Everything removed from setup is reachable in Settings or chat first.

### 6. Show the greeting and the offers in the first chat

Blocked by 2, 3 and 4.

- A failed greeting leaves the normal empty chat, with no error wall.
- Start at login appears only under the Anima app and only while it is off.
- Dismissed offers do not return.
- Settings gets the same start at login switch.

### 7. Check the whole first run in a browser

Blocked by 5 and 6. A new workspace with a fake model from welcome to greeting,
plus a rejected key, a stopped local server and resuming a saved workspace, on
desktop and phone sizes. Then one run with a real model.

### Later

Import memory and settings from Hermes, OpenClaw, Claude Code or Codex. LM Studio
in the provider catalog, which today lists only Ollama and vLLM as local servers.
