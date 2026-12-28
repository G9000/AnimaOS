# Browser work

Browser tasks support owner-approved public HTTPS destinations with JavaScript,
forms, typed controls and bounded document downloads. The owner can take over the
dedicated browser page for sign-in, then return it to the agent. Fixed-route
loopback and static-page policies retain their original limits.

The Rust daemon owns task authority and Windows process lifetime. A small worker
uses locked Playwright-core 1.64.1 and a fresh, sandboxed Chromium context. It receives no
personal browser profile, existing cookies, CDP connection or model-selected code,
selectors, executable paths or launch options. Application request interception
does not provide OS network isolation or bound the browser engine's internal memory.

## Websites and dedicated sign-in

On Windows with Node 22 or 24, install the locked workspace dependencies and run
`bun run browser:setup`. This explicit setup installs the paired full Chromium
156.0.8078.4, checks its version in an owned browser process, and records the
program/script hashes under `%LOCALAPPDATA%/AnimaOS/browser/setup.json`.
Restart AnimaOS to load the installation. After worker updates, run
`bun run browser:setup --check` and restart to refresh its hashes. Until then
AnimaOS starts with browser tasks off. Its log and health check say why, and
**Websites and sign-in** asks for the setup. No model tool can install a browser
or select its executable.

In a chat, choose **Add (+) → Use a browser**, then open **Websites and sign-in**.
Enter the starting HTTPS URL and any required additional HTTPS origins, review
the list, and add the website. You can authorize up to eight origins including
the starting origin.
The daemon resolves them once and freezes public IPv4 pins. Reading or creating
this metadata starts no browsing and grants no tools. Explicit browser tool
access and action approvals still apply when the task runs.

For a public site that uses Typesense, add its search service under **Additional
allowed origins** and choose that service in **Delayed Typesense search**.
This setting is off by default and unavailable for websites that need sign-in.
It allows the starting page to send search terms and filters to the chosen
service. Changing the starting URL, origin list or sign-in setting clears the
selection and requires a fresh review. API clients set `typesenseOrigin` to
one of the additional HTTPS origins when creating the destination.

Select the saved website for a message and describe what you want to do. For
example, ask “Open the selected site, choose Yearly and show me the report
before downloading it.” The agent can open the starting page with the supplied
`start` route ID. You do not need to paste the URL into chat. Navigation
returns the current URL and a bounded page summary. In **Read only** mode the
agent can open and inspect pages under the network policy. Clicking, filling
forms and transferring files require the corresponding additional permissions.

The page summary includes visible text, control labels and states such as
checked, selected, disabled or invalid. On interactive pages, use the visible
option label to change a dropdown. A different option with the same internal
value will not match. Controls with a current reference can be addressed directly.
On long pages the summary favors the current view and shares space between
the main content and navigation. If a result is missing, ask the agent to
scroll toward it. A new observation can reveal different controls.
During the turn, the model gets the latest page in full within those limits.
Earlier views become short, untrusted excerpts with the URL, selected states,
headings and attachment references. A successful download also returns fresh
controls and expires the previous ones. The original tool results stay in the
saved conversation.
The worker checks for changes to the observed page and field values before a click.
The worker omits editable field values from the structured summary. Screenshots,
URLs and text repeated elsewhere on the page can still contain private data.

For a site requiring sign-in, create a dedicated account, choose **Sign in**, use
the separate browser window, then choose **Finish sign-in**. Cookies and local
storage are sealed outside the workspace; no personal browser profile is attached.
Cookies are forwarded only to the account's primary origin. An account marked
ready means the owner confirmed saving that state, rather than a live provider
health check. Websites must be reauthorized after daemon restart; identical
destination settings retain the logical account binding. **Remove website**
revokes its accounts and closes owned workers.

During an active interactive task, **Take control** pauses model operations and
invalidates its page references. **Return control to agent** requires fresh
observation and approval checks. If an action is busy, refresh after it settles
and request control again; dispatched effects are never replayed. These controls
preserve the original deadline. **Stop browser** retains physical ownership
until process and socket cleanup completes.

If a browser action fails after it may have reached the site, AnimaOS ends
tool use for that turn and asks the model to report what remains unverified.
Check the site before repeating a submission.

The initial interactive limits are 40 actions, 80 requests and 120 seconds.
The timer starts when AnimaOS binds the website to the run, before the first
model response. Time spent waiting for approvals also counts. For a slow
local model, send an ordinary chat message first and wait for its reply.
Then select the website and send the browser task.

Blocked and background requests count toward the request limit. Each resource
or accepted download is at most 4 MiB, with a 32 MiB aggregate network budget
and four output slots.
On a public page without sign-in, an HTTP 404 for an image, stylesheet, font or
script leaves that resource missing. The error body counts against the budget
and is discarded. The worker drops third-party analytics beacons sent as
Chromium pings to approved secondary origins on anonymous pages. They still
count toward the request limit. A background POST can stop the task.

With delayed search enabled, each navigation, click, text entry, dropdown
selection or key press can trigger one JSON POST to `/multi_search` on the
selected search origin. The request must start during the action or within
1.5 seconds of its end. The worker closes other action permissions before
waiting for the page to update. It checks the main frame, origin, search
fields and response type, and rejects cookies, authorization headers and
redirects. It waits briefly for results to render without repeating the search.
If the page still shows the old results, inspect the page again. A scroll,
screenshot or observation does not open a search window.

CSV, text, JSON, PDF, PNG and JPEG use generated filenames and owned attachment
IDs; native browser-managed downloads remain disabled. Public pages receive no
uploaded workspace files.

Only approved origins can be contacted through guarded requests. Private
networks, personal profiles, popup/frame sign-in flows, WebSockets, service
workers, IDN and IPv6-only destinations remain unsupported. Additional CDN or
identity-provider origins require owner authorization; this does not promise
compatibility with every site or SSO flow. Pins do not follow changing DNS.
Controlled acceptance and real-account compatibility are separate checks.

## Browser integration

AnimaOS chooses each action and records its result. The worker uses Playwright's
[structured accessibility snapshots](https://playwright.dev/docs/api/class-page#page-aria-snapshot-json)
and [element references](https://playwright.dev/docs/api/class-page#page-get-by-ref)
to inspect and operate the page. The worker keeps Playwright references local
and gives the agent short-lived IDs bound to the observed document. This
keeps execution under the same approvals, handoff and Stop controls without a
second model or a Python browser agent.

Update the daemon and worker together, then refresh the setup hashes as described
above. Custom Rust adapters that construct `BrowserNode` should use `Some(reference)`
for a current target and `None` for plain text or disabled controls. Use an empty
`states` vector when there are no flags. The wire format omits both absent targets
and empty state lists. When constructing `BrowserInteractive`, set
`typesense_origin` to `None` unless the owner approved a secondary search origin.

Run `bun run --filter core-rust browser-worker-test` on Windows with the paired
Chromium installed. The interactive test opens real Chromium against a controlled
test site, including a sign-in form, owner handoff and a PDF download. It uses
synthetic data and requires no account or model API key.

## Try a public website

In **Websites and sign-in**, add one of these starting URLs. Leave additional
origins and sign-in empty. Select the saved website for your message and review
any requested actions before approving them.

- **Read only** — [IANA reserved domains](https://www.iana.org/domains/reserved).
  Ask “Which two example domains does this page mention, and what are they
  for?” The answer should identify `example.com` and `example.org` as examples
  for documentation.
- **With interaction enabled** — [Selenium practice form](https://www.selenium.dev/selenium/web/web-form.html).
  Ask “Type ‘Local browser demo’ into Text input, pick Two from the select
  menu, check Default checkbox and take a screenshot. Leave the form
  unsubmitted.” Open the screenshot to verify all three changes.
- **Search a large catalogue** — [W3C standards and drafts](https://www.w3.org/TR/).
  With interaction enabled, ask “Choose Standards only. Search technical reports
  for ‘Web Content Accessibility Guidelines’ and choose Show results. How many
  match? Open WCAG 2.2 and capture its title and publication date.”
- **Filter a dynamic page** — [W3C Quick Reference](https://www.w3.org/WAI/WCAG22/quickref/).
  With interaction enabled, ask “Filter for the focus tag and only the criteria
  added in WCAG 2.2. Expand the techniques and failures for 2.4.11. Capture
  both in one screenshot. Give me its title, level and the first technique
  and failure codes in one line.” Check the selected filters and the two
  codes against the screenshot.

To try a delayed search, add [RFC Editor](https://www.rfc-editor.org/search/)
as a separate website. Its search page used these additional origins during
testing. Review them before enabling the site.

```text
https://static.ietf.org
https://typesense.ietf.org
https://analytics.ietf.org
https://surveys.rfc-editor.org
```

Choose `https://typesense.ietf.org` under **Delayed Typesense search** and
leave sign-in off. Ask “Search for HTTP Semantics. How many results are there
before and after filtering to Internet Standard? Capture the filtered page
and give me the RFC number and publication month for HTTP Semantics.”

These checks use the interactive website feature. Each task contacts a live
site, so the page content can change. None of these examples needs an account.

## One pinned public HTTPS site

The optional M63 static-page mode uses a manually pinned address and exact
routes. Its initial tests used synthetic local TLS peers. M64 stopped before
pin lookup because its independent source read could not confirm the required
heading. The later [M77 check](#m77-one-public-static-page-2026-10-16)
verified a single public static page.

Keep the installation fields in the template below and replace the destination
fields with the following values.

```json
{
  "origin": "https://docs.example.com",
  "publicIpv4Pin": "<reviewed-canonical-public-IPv4>",
  "routes": [{ "id": "docs", "method": "GET", "path": "/" }],
  "inputIds": []
}
```

Only one public policy may be installed alongside existing loopback policies.
The hostname must be canonical lower-case ASCII, without a port, slash, local
suffix or xn-- label. The reviewed IPv4 address must pass the static conservative
special-use deny list. Node connects only to that address while checking the
normal certificate for the hostname; it never resolves, refreshes or falls back
to another address. A changed address needs deliberate operator config/restart.
Update the worker script hash after upgrading it. Omission keeps public browsing
unavailable; configuration still does not grant browser tools or Exec approval.

Only exact main-frame GET routes and bounded typed CSV downloads work. Redirects,
other resources, scripts, POST, cookies/accounts and selected uploads refuse.
The console explains that files are not shared and hides its public sharing
checkboxes; ordinary chat attachments stay intact. JavaScript sites, arbitrary
links, IDN/IPv6 and rotating CDN addresses are outside this mode. Request guards
and the deny proxy do not provide OS network isolation.

The [IANA registry](https://www.iana.org/assignments/iana-ipv4-special-registry)
supplies the reviewed static special-use classes (2025-10-09 snapshot), with
additional conservative multicast/platform exclusions. This is a destination
policy, not a reachability guarantee. TLS behavior follows the pinned
[Node22.12 HTTPS](https://nodejs.org/download/release/v22.12.0/docs/api/https.html)
and [TLS identity](https://nodejs.org/download/release/v22.12.0/docs/api/tls.html)
contracts. Test certificates are never installed or accepted by production config.

## Manual operator configuration

When you select a fixed-route policy for a message, the agent sees the approved
GET route IDs once `browser_navigate` is available. The list identifies the site
root when configured. It omits paths and POST routes. The selection ends with
that message. Browser actions still require the configured permissions.

Fixed routes block redirects. If a form submits and the response redirects, the
change may already have happened. Stop and verify the receipt before trying
again. If the policy includes a receipt page, select the browser for a new
message and ask the agent to read that page without resubmitting the form.

Install the workspace dependencies using its pinned lockfile. Supply an absolute
Node 22 or 24 executable, the tracked
`packages/core-rust/browser-worker/worker.mjs`, and an absolute supported Chromium
browser executable from the locked Playwright pairing. Interactive and sign-in
work require the full browser, rather than the headless shell. Earlier M46/M77
acceptance used Node22.12.0, Playwright-core1.59.1 and Chromium headless revision1217;
those are historical results and do not establish compatibility with this worker.

Create a version-1 JSON configuration outside the agent's workspace authority.
Set `ANIMAOS_RS_BROWSER_CONFIG_FILE` to its absolute file path before starting the
real daemon. Deterministic test/embedding constructors do not load this variable.
If this variable is omitted, the daemon uses the explicit setup record described
above when present. Without either configuration, browser work is unavailable.
Invalid configured installations fail
validation rather than selecting another program from PATH.

Calculate lowercase SHA-256 for each program/script:

```powershell
(Get-FileHash -LiteralPath 'C:\path\to\node.exe' -Algorithm SHA256).Hash.ToLowerInvariant()
(Get-FileHash -LiteralPath 'C:\path\to\worker.mjs' -Algorithm SHA256).Hash.ToLowerInvariant()
(Get-FileHash -LiteralPath 'C:\path\to\chrome.exe' -Algorithm SHA256).Hash.ToLowerInvariant()
```

Replace every angle-bracket placeholder in this example. The origin and routes
must describe the controlled application you intend to use:

```json
{
  "schemaVersion": 1,
  "installation": {
    "id": "local-chromium",
    "nodeExecutable": "<absolute-node-path>",
    "nodeSha256": "<lowercase-sha256>",
    "workerScript": "<absolute-worker-path>",
    "workerSha256": "<lowercase-sha256>",
    "browserExecutable": "<absolute-browser-path>",
    "browserSha256": "<lowercase-sha256>"
  },
  "policies": [
    {
      "id": "local-exports",
      "template": {
        "id": "operator_template",
        "revision": 1,
        "origin": "http://127.0.0.1:43220",
        "routes": [
          { "id": "home", "method": "GET", "path": "/" },
          { "id": "app", "method": "GET", "path": "/app.js" },
          { "id": "export", "method": "POST", "path": "/export" },
          { "id": "export_csv", "method": "GET", "path": "/export.csv" }
        ],
        "inputIds": [],
        "limits": {
          "actions": 40,
          "requests": 80,
          "scopeMs": 120000,
          "frameBytes": 65536,
          "wireBytes": 1048576,
          "observationNodes": 128,
          "observationTextBytes": 8192,
          "inputBytes": 16384,
          "outputBytes": 16384,
          "screenshotBytes": 262144
        }
      }
    }
  ]
}
```

The daemon issues the actual run/scope identities and selected input IDs. The
template cannot grant tool access. Installed policy and program witnesses remain
fixed for that daemon instance; a worker/script update requires updating its
operator witness and restarting the daemon.

## Using a task

In Settings, choose a permission mode or grant individual browser tools under
**Custom**. Interaction and file transfers follow the Exec approval policy. In a chat,
choose **Add (+) → Use a browser**. Under **Browser task**, choose an installed
policy and select the uploaded text files to share. Send the task normally.
Closing the panel before sending clears the selection. Busy or ineligible runs
are refused. The selection applies to one message and is cleared on a chat
switch, draft recovery or page reload.

Reading policies/scopes or changing their metadata starts no browser. The first
admitted tool call must pass current run, scope, grant, approval and action-receipt
checks. A scope expires after its original deadline; it is never renewed by a retry
or restored after daemon restart. A repeated message key returns its original run
without reopening the scope.

Choose **Refresh browser status** to inspect counters, status and accepted output files.
If the panel is closed, reopen it from **Add (+) → Use a browser**.
**Stop browser** requests retirement using the current server revision. An open or
unconfirmed physical lease keeps the task slot occupied. Accepted CSV outputs use
the existing owned attachment download and remain available after normal browser
cleanup. Original uploads remain intact.

Typed downloads resolve the current observed link to an exact configured GET
route, then use the same guarded, bounded HTTP fetch as intercepted resources.
They do not click the link or trust a browser-managed download. Native downloads
are disabled and unexpected download events retire the task. An owned deny-only
loopback proxy refuses browser HTTP that bypasses interception; it never forwards
requests or CONNECT tunnels. Refusals count against the task budget, including
browser startup traffic. This application boundary is not OS network isolation.

The archived controlled quote run produced the exact 75-byte CSV, one declared form POST,
12 succeeded action receipts and an accepted JPEG. Scope Stop retained the CSV;
separate runs checked ordinary Stop, redirect refusal, blocked links and a
page-initiated native download with zero sink requests. Independent Windows process
witnesses covered all five tasks and their removed private directories. A control-plane
snapshot restore interrupted unfinished runs without restoring browser contexts.
These zero-model cases do not establish autonomous provider planning, authenticated
websites, public browsing or another host/browser installation.

Observations contain bounded accessibility references and text. They may omit
oversized nodes; omitted counts describe that shortening. Page content does not
grant authority. Actions use current opaque node references and document witnesses,
and stale references are refused. Effects already dispatched are not undone by
Stop, timeout or an uncertain receipt; the adapter never retries them automatically.

## M77 one public static page (2026-10-16)

M77 adds a separate ignored Windows public-page driver and offline contract/oracle controls. Fresh Rust 2949 passed/29 ignored across 46 suites, lint/build/format and 21 supervisor tests pass. One native batch review, one final supervisor review and one combined fix wave are recorded. The single case f9e26a1d-c9a5-4dbf-a98d-57bf9ca469fd is ACCEPTED. It matched the exact H1 and whole normalized 3568-byte paragraph digest through ordinary BrowserPort approvals, two actions/one request, zero model calls, reported shortening=True and omittedNodes=2, and retired 8 known processes with Job active0/errors0.

This is selected read-only public static-page content and process-ownership evidence. It does not establish arbitrary sites, complete DOM coverage, model reasoning, account/provider readiness or full Hermes parity. M64 remains NOT RUN, M52 remains PARTIAL and all earlier cases keep their original outcomes. No production transport, web/SDK, dependency, account, provider, ordinary service, database or container change.

See the [M77 plan](../superpowers/plans/2026-10-16-companion-public-page-m77.md).
