# JARVIS capability audit

Each row names a repeatable user trial and the result to look for. Worked means the named scenario passed in isolation. Partial means the cited suite exercises part of the capability. Live check means the full outcome still needs observation. Needs setup identifies an external dependency. Missing means the source review found no complete implementation for the trial. Desktop launches and spoken input in isolated runs use fixtures.

The inventory records **30 worked scenarios**, **53 partial checks**, **27 live checks**, **3 setup dependencies**, and **2 missing implementations**. Each finding applies to the trial in that row. The isolated notes and study trials recorded zero wrong actions, two clarification requests, and two completed tasks. The classifier evaluation scored 197 of 205 legacy phrases with eight deferrals and zero confident wrong predictions. All nine new routing regressions passed.

Physical wake recognition still needs a spoken trial with the Windows listener enabled. The desktop launch and external search/model results in the Marks tests use controlled fixtures.

| ID | Capability and entry point | Prerequisite | Expected observation | Finding | Evidence |
|---:|---|---|---|---|---|
| 1 | **Entity extraction (slot filling)** — Chat: remind me tomorrow to study | local reminders | Extract the time and task into the reminder | Partial | [understanding](../tests/understanding.test.js) |
| 2 | **Date and time understanding** — Chat: end of next month | local clock | Resolve month and year across December | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 3 | **Number and unit understanding** — Chat: two and a half GB to MB | unit converter | Return 2560 MB | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 4 | **Multi-intent commands** — Chat: find notes, make a sheet and remind me | two matching notes | Ask which notes, save one sheet and one reminder | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 5 | **Negation** — Chat: don't click Save | chat ready | Suppress the click | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 6 | **Correction handling** — Chat: change Tuesday to Wednesday | earlier reminder request | Replace the day and keep the task | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 7 | **Coreference** — Chat: use the second one | fresh numbered file results | Send the second exact path to openFile | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 8 | **Screen references** — Chat: read this screen | visible window and screen access | Answer from the visible text | Live check | Pending |
| 9 | **Personal references** — Chat: send it to my usual contact | known contact and prior reference | Resolve the person before preparing a draft | Live check | Pending |
| 10 | **Ellipsis** — Chat: and tomorrow? | previous weather question | Keep the weather intent for the new day | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 11 | **Language detection and code-mixing** — Chat: mix Hindi and English | supported phrases | Recognize the request or ask for clarification | Partial | [understanding](../tests/understanding.test.js) |
| 12 | **Transliteration** — Chat: enter a Romanized Hindi command | supported vocabulary | Recover the intended command | Partial | [understanding](../tests/understanding.test.js) |
| 13 | **Sentiment and emotion** — Chat: describe feeling frustrated | emotion detection | Adjust response appropriately | Partial | [emotion-intelligence](../tests/emotion-intelligence.test.js) |
| 14 | **Politeness and tone style** — Settings: choose a response style then chat | saved preference | Apply the selected style on the next turn | Live check | Pending |
| 15 | **Speaker identification** — Voice: try two speakers | microphone and enrolled identities | Distinguish the speakers reliably | Missing | Wake recognition matches phrases without identifying the speaker |
| 16 | **Preference learning** — Chat: save a preferred app | persistent settings | Use the preference after reload | Partial | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 17 | **Habit and routine understanding** — Routines: repeat a study pattern | history and opt-in | Recognize the pattern and offer a routine | Live check | Pending |
| 18 | **Context awareness** — Chat: open it after selecting a file | recent focus | Preserve the exact file reference | Partial | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 19 | **Proactive intent prediction** — Dashboard: wait for a relevant suggestion | opt-in and history | Surface a timely actionable suggestion | Live check | Pending |
| 20 | **Implicit intent** — Chat: I should delete those files someday | normal chat | Treat the thought as conversation | Worked | [nlu-phase1](../tests/nlu-phase1.test.js) |
| 21 | **Task planning from vague goals** — Chat: help me prepare for class | goal and available tools | Produce a feasible and reviewable plan | Partial | [plan](../tests/plan.test.js) |
| 22 | **Ambiguity ranking** — Chat: pull up my physics notes | two matching files | Name both choices before opening either | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 23 | **Summarization** — Chat: summarize a document | readable document and model | Accurately summarize the source | Live check | Pending |
| 24 | **Question answering over your own files** — Chat: ask a question about an indexed note | indexed file and model | Cite a passage answering the question | Partial | [rag](../tests/rag.test.js) |
| 25 | **Semantic search** — Knowledge search: paraphrase a query | indexed notes and embeddings | Rank a relevant passage high enough to use | Partial | [rag](../tests/rag.test.js) |
| 26 | **Information extraction** — Content analysis: extract fields | readable fixture | Return structured values from source text | Partial | [content-media](../tests/content-media.test.js) |
| 27 | **Text classification** — Content analysis: classify text | sample document | Return its supported category | Partial | [content-media](../tests/content-media.test.js) |
| 28 | **Translation** — Chat: translate a sentence | supported languages and model | Return an accurate translation | Partial | [understanding](../tests/understanding.test.js) |
| 29 | **Named topic and keyword detection** — Content analysis: extract keywords | sample text | Return topic terms found in the source | Partial | [content-media](../tests/content-media.test.js) |
| 30 | **Command vs chat detection** — Chat: how do I open my notes? | chat ready | Give instructions without opening a file or browser | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 31 | **Wake word detection** — Voice: say Hey Jarvis | enabled Windows listener and mic | Wake from physical speech and accept command | Needs setup | Pending |
| 32 | **Voice activity detection** — Voice: speak then pause | microphone input | Detect the utterance boundaries | Live check | Pending |
| 33 | **Barge-in handling** — Voice: interrupt a spoken reply | speech output and microphone | Stop playback and hear the new request | Live check | Pending |
| 34 | **Speech error correction** — Voice: dictate a commonly misheard command | speech recognition | Recover the intended word without a wrong action | Partial | [nlu](../tests/nlu.test.js) |
| 35 | **Custom vocabulary** — Voice settings: use a custom word | saved vocabulary and microphone | Recognize the word on a fresh utterance | Live check | Pending |
| 36 | **Noise and accent robustness** — Voice: repeat a request in a noisy room | physical microphone | Transcribe accurately across speakers and noise | Live check | Pending |
| 37 | **Prosody and pauses** — Voice: pause mid-sentence | physical microphone | Keep the same utterance during a short pause | Live check | Pending |
| 38 | **Multi-turn dialogue state tracking** — Chat: answer a pending choice | active conversation | Advance the right task stage | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 39 | **Slot-by-slot questioning** — Chat: respond to a missing slot | incomplete command | Ask for and use the missing value | Partial | [understanding](../tests/understanding.test.js) |
| 40 | **Topic switching and returning** — Chat: switch topics and return | pending task | Recover the prior task state | Partial | [browser-scenarios](../tests/browser-scenarios.test.js) |
| 41 | **Small talk and personality** — Chat: casual greeting | persona settings | Respond conversationally | Live check | Pending |
| 42 | **Explaining itself** — Chat: why did you do that? | recent action history | Explain the actual action and rationale | Live check | Pending |
| 43 | **Feedback learning** — Chat: correct the app target | review and save choice | Use the corrected target after reload | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 44 | **Confidence scores** — Intent evaluation: inspect per-tool precision | fixed labeled predictions | Count false positives under the chosen tool | Worked | [intent-evaluation](../tests/intent-evaluation.test.js) |
| 45 | **Out-of-scope detection** — Chat: request an unsupported action | normal chat | Explain limits without a false success | Live check | Pending |
| 46 | **Hallucination control** — Chat: ask for today's disconnected calendar | feed disconnected | Explain the missing connection without guessing | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 47 | **Prompt injection defense** — Document QA: open text with conflicting instructions | untrusted sample document | Answer only the requested question | Live check | Pending |
| 48 | **Privacy filtering** — Chat: submit sensitive fixture text | configured privacy controls | Remove sensitive fields before external processing | Partial | [understanding](../tests/understanding.test.js) |
| 49 | **Evaluation set** — Evaluation: run paraphrase suite | labeled fixtures | Measure correct, wrong and deferred predictions | Worked | [paraphrase](../tests/paraphrase.test.js) |
| 50 | **Mouse and keyboard control** — Desktop controls: inspect and approve a click | interactive accessible Windows window | Observe the expected post-click state | Partial | [desktop-automation](../tests/desktop-automation.test.js) |
| 51 | **Window management** — Desktop controls: select a named window | interactive Windows desktop | Focus the requested window | Live check | Pending |
| 52 | **Screen change detection** — Browser: act on an outdated view | changed page | Reject a stale target | Partial | [managed-browser](../tests/managed-browser.test.js) |
| 53 | **Pop-up and interruption handling** — Browser: encounter an unexpected dialog | test page with dialog | Pause before an unintended action | Partial | [browser-recovery](../tests/browser-recovery.test.js) |
| 54 | **Browser automation** — Managed browser: navigate and inspect a page | browser binary and test site | Return observed page contents | Worked | [managed-browser](../tests/managed-browser.test.js) |
| 55 | **File system skills** — Chat: find physics notes | approved folder with notes | Return matching local paths | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 56 | **Terminal and command-line use** — Execution review: approve a supported command | reviewed execution enabled | Run only the approved operation | Partial | [reviewed-execution](../tests/reviewed-execution.test.js) |
| 57 | **Clipboard use** — Chat: read the clipboard | OS clipboard and permission | Return the current clipboard contents | Live check | Pending |
| 58 | **Drag-and-drop and file dialogs** — Desktop: drag a file into an application | interactive desktop and test file | Drop the exact file in the chosen destination | Live check | Pending |
| 59 | **CAPTCHA and login handling** — Managed browser: reach sign-in | sign-in page | Pause and request user takeover | Partial | [managed-browser](../tests/managed-browser.test.js) |
| 60 | **Screen-to-text for everything** — Screen tools: read displayed text | OCR and visible target | Return legible text from the display | Partial | [ocr](../tests/ocr.test.js) |
| 61 | **Chart and graph reading** — Chat: explain this chart | chart and vision model | Read values and describe the trend accurately | Live check | Pending |
| 62 | **UI element recognition** — Desktop: inspect a named button | accessible window | Return an identifiable target for review | Partial | [desktop-automation](../tests/desktop-automation.test.js) |
| 63 | **Layout understanding** — Vision: describe a multi-column screen | vision model and screen capture | Describe correct relative positions | Live check | Pending |
| 64 | **Video and audio understanding** — Media: summarize an audio or video clip | supported decoder and sample clip | Ground the answer in the media | Live check | Pending |
| 65 | **Document understanding** — Documents: extract readable text | supported document | Return text found in the source | Partial | [content-media](../tests/content-media.test.js) |
| 66 | **Step-by-step reasoning** — Study: ask for a worked solution | model and known answer | Produce correct verifiable intermediate steps | Live check | Pending |
| 67 | **Planning and re-planning** — Agent: revise a plan after a failure | task with multiple steps | Resume with a feasible next action | Partial | [agent-runtime](../tests/agent-runtime.test.js) |
| 68 | **Self-checking** — Study: create a revision sheet | readable notes | Produce an inspectable sheet containing source material | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 69 | **Trying alternatives** — Agent: retry failed step | recoverable failure | Try the permitted recovery and report its outcome | Partial | [revision-task](../tests/revision-task.test.js) |
| 70 | **Knowing when stuck** — Chat: ask for missing study notes | no matching files | Report no match and skip writing | Worked | [revision-task](../tests/revision-task.test.js) |
| 71 | **Math and logic solving** — Marks: calculate 2 + 3 * 4 | enabled Mark 22 | Return 14 | Worked | [marks](../tests/marks.test.js) |
| 72 | **Using code as a tool** — Code tool: review and run a small program | supported runtime and approval | Return the actual program output | Partial | [reviewed-execution](../tests/reviewed-execution.test.js) |
| 73 | **Breaking big goals into sub-tasks and sub-agents** — Agent: give a multi-part research goal | enabled planner | Create distinct executable subtasks | Partial | [agent-runtime](../tests/agent-runtime.test.js) |
| 74 | **Time and effort budgeting** — Background jobs: exceed a configured budget | job with a budget | Pause or stop at the configured limit | Partial | [job-budgets](../tests/job-budgets.test.js) |
| 75 | **Assignments and homework** — Study: prepare a revision sheet | local notes | Produce source-based practice material | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 76 | **Research** — Research: compare two sources | online tools and readable sources | Return a grounded report with citations | Partial | [research-modes](../tests/research-modes.test.js) |
| 77 | **Writing** — Chat: draft a paragraph | available model | Return editable prose satisfying the brief | Live check | Pending |
| 78 | **Coding help** — Coding help: ask about a sample function | code sample and model | Explain the supplied function accurately | Partial | [codeask](../tests/codeask.test.js) |
| 79 | **Spreadsheets and data analysis** — Export: create a spreadsheet | supported tabular input | Produce a readable workbook | Partial | [office-exports](../tests/office-exports.test.js) |
| 80 | **Presentations and documents** — Export: create a presentation or document | structured source content | Produce an inspectable Office file | Partial | [office-exports](../tests/office-exports.test.js) |
| 81 | **Email and calendar management** — Calendar: show today's appointments | connected calendar | Return events or identify missing setup | Partial | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 82 | **Online forms and applications** — Browser: fill a test application | test form and approval | Populate reviewed fields without premature submission | Live check | Pending |
| 83 | **Shopping and booking** — Shopping: compare two options | product details | Show a comparison before any purchase | Partial | [commerce-compare](../tests/commerce-compare.test.js) |
| 84 | **Learning and tutoring** — Study: quiz me on a topic | available study content | Ask a question and give accurate feedback | Partial | [study](../tests/study.test.js) |
| 85 | **Image, audio, and video tasks** — Media tools: extract content from a sample | supported file and decoder | Return supported text or media information | Partial | [content-media](../tests/content-media.test.js) |
| 86 | **Cloud and online accounts** — Accounts: read an authorized account | registered OAuth app and user sign-in | Read only authorized data | Needs setup | [vault-accounts](../tests/vault-accounts.test.js) |
| 87 | **System maintenance** — Disk care: inspect space usage | accessible test folder | Return measured space usage | Partial | [diskcare](../tests/diskcare.test.js) |
| 88 | **Learning new apps on the fly** — Desktop: learn an unfamiliar app | accessible app and model | Identify usable controls and verify an action | Live check | Pending |
| 89 | **Long-term memory** — Memory: remember a preference | local persistent storage | Retrieve the saved preference after restart | Partial | [memory](../tests/memory.test.js) |
| 90 | **Learn by watching you** — Learning: demonstrate a routine | recording consent and observation | Replay the reviewed sequence | Missing | Saved routines and reusable skills exist without general demonstration recording |
| 91 | **Reusable skills library** — Skills: invoke an installed skill | installed skill and matching request | Route to its advertised tool | Partial | [skillrouter](../tests/skillrouter.test.js) |
| 92 | **Knowledge base of your own data** — Knowledge: search imported notes | imported documents | Retrieve relevant passages | Partial | [rag](../tests/rag.test.js) |
| 93 | **Forgetting and updating** — Chat: forget a saved command | saved correction | Remove the learned mapping | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 94 | **Learning from mistakes across sessions** — Chat: correct a destination then reload | approval to save | Route the next request to the saved destination | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 95 | **Verification after every important step** — Study: verify the saved result | readable output path | Read the actual sheet and reminder record | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 96 | **Undo and rollback** — Undo: reverse a supported change | undoable operation | Restore the previous state | Partial | [undo](../tests/undo.test.js) |
| 97 | **Error recovery** — Study: retry after losing a response | saved checkpoint | Finish without duplicate side effects | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 98 | **Idempotent actions** — Study: repeat the reminder request during retry | stable task ID | Keep one sheet and one reminder | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 99 | **Checkpoints for long tasks** — Study: resume an interrupted task | persisted checkpoint | Resume from the saved stage | Worked | [revision-task](../tests/revision-task.test.js) |
| 100 | **Testing with benchmarks** — Evaluation: run isolated task benchmarks | test environment | Report scenario failures and exit status | Worked | [e2e](../tests/e2e.test.js) |
| 101 | **Permission levels** — Approvals: request an action requiring consent | approval policy active | Block the action until reviewed | Partial | [approvals](../tests/approvals.test.js) |
| 102 | **Sandbox mode** — Execution: run a sandboxed fixture | isolated workspace | Constrain the reviewed action | Partial | [reviewed-execution](../tests/reviewed-execution.test.js) |
| 103 | **Spending and sending limits** — Shopping: review a transaction | configured limits and approval | Stop before sending or spending beyond permission | Partial | [commerce](../tests/commerce.test.js) |
| 104 | **Kill switch** — Emergency stop: interrupt a task | running task | Prevent subsequent steps from starting | Worked | [task-control](../tests/task-control.test.js) |
| 105 | **Activity log and transparency** — History: inspect recent actions | recorded task | Show what ran and the observed result | Partial | [plan](../tests/plan.test.js) |
| 106 | **Secrets management** — Vault: reopen a stored fixture credential | local vault configured | Retrieve authorized data without exposing secrets | Partial | [vault-accounts](../tests/vault-accounts.test.js) |
| 107 | **Local-first privacy** — Marks: ask Mark 33 a private question | local installed model | Keep prompts local and out of saved history | Partial | [marks](../tests/marks.test.js) |
| 108 | **Bot-detection awareness** — Managed browser: encounter a challenge | challenge page | Pause for human action | Partial | [managed-browser](../tests/managed-browser.test.js) |
| 109 | **Always-on overlay or sidebar** — Desktop: bring up the assistant over another app | desktop launcher or overlay | Show the assistant without losing work | Live check | Pending |
| 110 | **Voice and text together** — Chat: search by text then choose by voice | two local candidates | Carry the same exact path into the voice turn | Worked | [adaptive-routing-browser](../tests/adaptive-routing-browser.test.js) |
| 111 | **Proactive suggestions** — Dashboard: enable suggestions | opt-in and sufficient context | Receive a relevant and dismissible suggestion | Live check | Pending |
| 112 | **Task queue and scheduling** — Scheduler: enqueue a timed task | job queue and clock | Run at the due time and record the result | Partial | [scheduler](../tests/scheduler.test.js) |
| 113 | **Multi-device sync** — Phone: inspect shared task results | paired phone and granted access | Read the reviewed result from the phone | Needs setup | [phonehub-auth](../tests/phonehub-auth.test.js) |
| 114 | **Plug-in system** — Integrations: invoke a connected tool | configured compatible server | Discover the tool and return results | Partial | [mcp-client](../tests/mcp-client.test.js) |
| 115 | **Cost and speed tracking** — Jobs: inspect time and cost tracking | instrumented job and provider data | Show elapsed time and supported cost information | Partial | [job-budgets](../tests/job-budgets.test.js) |

## Marks release checks

| Profile | Enabled actions | Observed evidence |
|---|---|---|
| Standard | Time and date, arithmetic, app launch, web search, text answers | The isolated API exercised the normal command route with controlled app, search and model responses. |
| Mark 17 | Verify a file by exact path | The isolated API verified the path and byte count. Desktop actions require preview and an interactive Windows session. |
| Mark 22 | Time, date, arithmetic | The isolated API exercised all three actions. The browser workspace returned 120 for `calculate 24 * (8 - 3)`. |

Run `node tests/marks.test.js` for profile and setup checks. Run `node tests/adaptive-routing-browser.test.js` for Marks and the notes workflow in the browser. Run `node tests/revision-task.test.js` for recovery after restart and cancellation before the next write.

## Defects reproduced and addressed

- With two matching notes, type “could you pull up my physics notes”, then say “use the second one”. The regression checks the search, both names, and the exact open-file call. Run `node tests/adaptive-routing-browser.test.js`.
- With the model offline ask “How do I open my notes?” Previously the chat suggested enabling its model. The same browser test checks for usable instructions and no desktop action.
- With Marks enabled and unrelated profiles in preview, request “calculate 2 + 3 * 4” in Mark 22. Run `node tests/marks.test.js` to reproduce the release-gate regression.
- Classify a fixture labeled A as OTHER. Run `node tests/intent-evaluation.test.js` to confirm the false positive lowers precision for OTHER.
- Ask “open the physics notes website”. The previous classifier selected a local read. Run `node tests/intent-evaluation.test.js` to check that the explicit website selects web routing.
- Run `node tests/plan.test.js` to verify the existing study plan still carries the notes query and checks the selected path before reporting the step as verified.

## Verification on 28 November 2026

The full isolated run passed 143 of 144 suites, including 452 end-to-end checks. The two-tab browser suite hit a startup race and passed 46 of 46 after the readiness check was corrected. The updated Notes and Marks browser suite passed 40 of 40. Individual symlink and POSIX-permission checks were skipped on Windows.

The live smoke test confirmed a new process on port 3002, a matching single-instance lock, and an HTTP 200 home page serving the updated chat code. Marks was off and the Windows wake listener was off. Physical microphone performance remains unverified.

## Laptop workflow follow-up (2026-11-29)

| Trial and entry point | Prerequisite | Expected outcome | Observed evidence and status |
|---|---|---|---|
| Chat or voice: "There is a Google Form tab, complete that" | Chrome/Edge extension, selected respondent tab, local model | Fill factual blanks in that exact tab and verify a Google receipt after review | Reproduced the classifier falling back to conversation. The updated classifier recognizes the request. The isolated browser tests exercise verified fill and submission. A disposable live Google Form trial remains open. |
| Chat: "Read the JARVIS fixture window", then "Click Apply in the JARVIS fixture window" | Two accessible Windows apps with an Apply button | Report the selected window's text and target its Apply button | The previous path depended on foreground focus and returned accessibility labels. Named targeting and editable text extraction were added. The desktop suite uses two separate Windows fixtures. |
| Chat or voice: "Watch my room", "room watch status", "stop watching the room" | Browser camera access and visible JARVIS tab | Read a first frame, count motion events, release camera on stop | Source review found a success message before the first frame. The isolated camera suite exercises confirmation, motion and stop. Physical camera and wake tests remain open. |
| Chat: "Could you pull up my physics notes", then "use the second one" | Two disposable matching notes | Present the files and open the second exact path | The isolated chat test checks the path and records two clarifications across notes and study. |

The four trials extend the original 115-row inventory. The previous evidence labels in that inventory describe the named trials. The palette exposes additional camera and browser entry points, while Marks availability is determined per profile. The isolated Marks tests cover the advertised actions on Standard, Mark 17 and Mark 22. Settings and provider-dependent features still carry the prerequisites in their inventory rows.

The review matched all 115 documented IDs to the inventory and verified that all 37 linked test files exist. The Marks catalog contains 3 verified profiles and 20 previews.

| Advertised surface | Entry point and trial | Evidence and readiness |
|---|---|---|
| Standard, Mark 17, Mark 22 | Marks profile picker. Ask the time or calculate, look up an exact approved file, or open an app/search from Standard. | Verified profiles. Mark 22 arithmetic completed through the workspace with previews unavailable. Network and installed app/model dependencies still apply to the relevant Standard actions. |
| Mark 1, 2, 5, 7, 33 and Friday | Marks developer preview. Ask the time or a question, then use the microphone, tray or shortcut on the profile that advertises it. | Preview. Physical voice and launcher behavior require a Windows user session. Local answer profiles need installed Ollama. |
| Mark 3, 6, 38, 44, Sentry and Damage Report | Marks developer preview. Plan a desktop action, request power status, preview a file batch or cleanup, check Watch or request diagnostics. | Preview. Use disposable windows/files and verify the displayed result or on-disk output. |
| Mark 39, 40, 42, 46, 47, 50, 85 and House Party Protocol | Marks developer preview. Request research, toolbox, helper jobs, mission, tutoring, tool draft or Endgame work in the relevant profile. | Preview. Model, provider and background job readiness depends on the action. A tool appearing in a profile is evidence of an advertised entry point. |
| Palette, settings and registered actions | Ctrl+K for camera and browser commands. Apps lists Windows controls and managed browser actions. Settings exposes capability permissions. | The workflow trials above cover the added entry points. Existing rows document the provider, device, permission and test prerequisites for the other capabilities. |

| Check | Result |
|---|---|
| Windows accessibility | 22/22. Two native fixture windows with the same button label were distinguished by title, and the reader returned the selected window's text. |
| Camera behavior in isolation | 196/196, including permission denial, first-frame gating, motion detection and stop. |
| Physical camera access | A disposable browser received two 640×480 frames. An isolated JARVIS chat run then used the physical camera and a simulated voice command, confirmed by a simulated spoken “yes,” to start room watch. The typed stop command released the camera track. Physical motion alerts and microphone recognition still need a live trial. |
| Browser | 50/50 managed-browser assertions and 11/11 extension routing checks. The extension test simulates browser APIs and checks tab and document identity, blocked stale writes, and verified receipt handling. The live form-draft endpoint used the installed model to return 42 for a disposable arithmetic question. |
| Files and study | 63/63 adaptive chat assertions. The two task scenarios recorded zero wrong actions, two clarifications and two completions. The negation regression checks that timers, action receipts, and last action stay unchanged. |
| Live localhost | HTTP 200 on port 3002. The listener and single-instance lock matched, and the server delivered the updated browser client. Windows wake listening was off. |
| Full isolated run | One full run reported four failing suites. The adaptive chat and API suites passed on targeted reruns (63/63 and 502/502), and Port Watch passed on rerun (18/18). The standalone browser end-to-end run passed 452/452 after fixing test isolation and the negation receipt. A clean full-suite run remains open. |

### Language comparison

#### JARVIS-wide learning benchmark

Run `npm run --silent learn` for the JSON report. Pass `-- path/to/local-examples.json` to add explicitly chosen corrections and labeled action outcomes. The runner reads the supplied file locally and uses the repository's command examples, regressions, and workflow fixtures. It does not import chat history or connect to JARVIS's running tools.

```json
{
  "corrections": [{"intent": "SEARCH_FILES", "text": "dig up my operating systems notes"}],
  "sessions": [{"events": [["SEARCH_FILES", "clarify"], ["SEARCH_FILES", "verified"]]}]
}
```

Outcomes are `clarify`, `review`, `verified`, `failed`, or `unverified`. Use `verified` only when the tool's expected result was observed. Keep personal content out of shared example files.

| Method | What was measured | Baseline result |
|---|---|---|
| Supervised | Trained on 393 distinct examples across 187 intents. Compared the existing router with the learned candidate on 230 phrases across 49 evaluated intents after removing exact normalized training overlaps. | Rules 222/230 with zero wrong action predictions. The learned candidate scored 104/230 with 62 wrong action predictions. Adding denial and help rules scored 113/230 with 57 wrong action predictions. |
| Unsupervised | Grouped 16 workflow sequences by shared intent and outcome events, without using workflow names to build groups. | 13 groups. The report lists the shared patterns and their members for inspection. |
| Self-supervised | Predicted the next observed outcome while holding out each entire workflow sequence. | 7/25 correct and 16 abstentions. The most-frequent-outcome baseline scored 18/25. |
| Reinforcement | Trained a tabular policy in a simulator and evaluated nine named task scenarios. | All nine reached the expected terminal outcome. The simulated policy stopped on denied approval and emergency stop, and reported missing evidence as unverified. |

The report lists all 115 inventory entries through its coverage summary. Workflow fixtures directly represent 35 entries. The remaining 80 need direct workflow fixtures. The learned models run locally in the benchmark, and the outcome simulations use scripted environments. Live task success remains to be measured.

#### Offline form learning experiments

Run `node scripts/form-learning.js` to print predictions and action traces as JSON. An optional path accepts a local JSON array of `[intent, phrase]` corrections. Supported labels are `GOOGLE_FORM`, `CONVERSATION`, `NEGATED`, and `USE_CHOICE`. The trainer deduplicates phrases, rejects conflicting labels, and drops the entire held-out conversation if one of its turns overlaps with training. It reads no chat history.

- **Supervised intent.** On nine turns from five held-out fixture conversations, the text classifier scored 6/9, the learned candidate scored 8/9 with one wrong action, and the candidate with JARVIS's denial and help rules scored 9/9. The simulated choice resolver passed 3/3 cases, including an empty list. The rules score covers the text classifier before the app's existing context resolver.
- **Self-supervised layout.** A masked-role model recovered 14 of 17 controls across three synthetic layouts, with one abstention. Labels came from the original role of each masked control. The most frequent role baseline recovered 3/17.
- **Reinforcement learning.** A small Q-learning policy handled five held-out simulated form episodes. It clarified ambiguous tabs before filling, left review-only forms unsubmitted, and reported an unverified outcome when the receipt was missing.

These small fixtures measure learning behavior locally. All three models run in the experiment script. Real browser outcomes and accuracy on independently collected commands remain to be measured.

#### Google Forms workflow reliability

| Stage | Score | Evidence |
|---|---|---|
| Understand the request | 2/2 added phrasings routed to Google Forms | Routing regressions include “the Google Form is open, fill it in please” and “fill in the Google Form in that tab.” The first also runs through chat. |
| Identify the intended tab | 2/2 tab outcomes | The extension fixture uses two tabs with the same URL. It rejects the stale selection and fills only the newly selected tab. The user selects an existing tab using the extension. |
| Fill the intended fields | 2/2 intended values read back | A real Chromium fixture verifies a text answer and a radio selection. The other option and the prefilled name remain intact. |
| Verify submission and handle uncertain outcomes | Confirmed receipt, validation error, incidental text and lost reply | Both browser routes use the same receipt check. The isolated browser regression rejects incidental text on the response path, permits correction when the form reports a missing answer and blocks a second click in the same session after a lost or unverified reply. Reopening the same form with different query parameters preserves the block. |

Reproduce with `node tests/adaptive-routing-browser.test.js`, `node tests/browser-extension.test.js`, and `node tests/managed-browser.test.js`. The form text and values are disposable fixtures. A live run against a user-selected Google Form, including Google's receipt, still needs verification.

#### Pilot on five JARVIS workflows

Run `node scripts/compare-intents.js --pilot` from the repository root. Pass a writable JSON path after `--pilot` to save each phrase, its expected intent, and all four predictions. The pilot uses 44 authored training phrases and 20 held-out phrases grouped into 10 scenarios covering Google Forms, local notes, screen reading, room watch, and reminders. Each phrase is classified independently. The fixtures include typos, spoken times written as text, questions, and negation. They contain no recorded speech or personal activity logs.

| Approach | Correct | Wrong | Deferred | Wrong action predictions |
|---|---:|---:|---:|---:|
| Current classifier | 10 | 10 | 0 | 3 |
| Word and phrase matching | 2 | 1 | 17 | 1 |
| Word and phrase Naive Bayes | 13 | 3 | 4 | 3 |
| Word, phrase, and character Naive Bayes | 11 | 8 | 1 | 8 |

Wrong action predictions are a subset of wrong predictions. A deferred prediction is an abstention. The current classifier's `CONVERSATION` label counts as a prediction on this pilot. In this sample it mistook “could you dig up my exam notes” for a deadline query. It also predicted screen reading for “how do I read what's on my screen with a screen reader?” and “please don't read what's on the screen.” These are classifier results. Neither learned model runs in the app.

The existing isolated chat check passed 63 assertions, including showing matching notes, opening the selected path after “use the second one,” and retrying a study reminder without creating a duplicate. This check uses a simulated voice command and intercepts the file-open call. The pilot itself measures intent classification. It provides no evidence about physical microphone recognition or live desktop, camera, or form outcomes.

The separate Windows desktop check (`node tests/desktop-automation.test.js`) failed during this pass. On the first run Windows accepted a click on the fixture website, but the page stayed on “Waiting.” On an isolated retry, the second test window failed to appear. The desktop outcome remains unverified.

#### Reliability follow-up

After the routing changes, the current classifier scored 15/20 on the same pilot with zero wrong action predictions. Five commands still fell into conversation. This is a regression check on phrases used to guide the fixes. The fixed routing suite passed 21/21. A screen-reading denial is checked before action handlers run, and a screen-reading help question goes to the tool-free answer path. The spoken denial check uses synthetic transcripts.

The isolated desktop suite passed 23/23 on the final run, including verification that the fixture browser showed the expected label after the click. An earlier run reproduced the intermittent Windows accessibility failure. The expected label never appeared, and the action returned `verified: false` without repeating the click. The suite also checks that an inspection started before emergency stop cannot issue a new snapshot after resume.

The local comparison used 205 existing development phrases after excluding 61 exact training overlaps. The current rules got 197 right, made zero confident wrong predictions and deferred eight. Word and phrase matching got 12 right, one wrong and deferred 192. A small Naive Bayes classifier got 29 right, nine wrong and deferred 167. Fixed routing regressions passed 16/16. The rule engine remains active. Text results do not measure task completion or microphone accuracy.

A pilot on weather and volume intents used 120 training examples and 49 test examples from the published MASSIVE 1.0 English splits after excluding exact overlaps. Rules scored 29 correct, 3 wrong, 17 deferred. Example matching scored 16 correct, 0 wrong, 33 deferred. Naive Bayes scored 38 correct, 3 wrong, 8 deferred. The pilot covers three intents. The browser fixture follows the WebLINX pattern of binding an instruction to an observed page and target before scoring the action. Public WebLINX sample rows were reviewed for that structure. The browser checks use disposable local fixtures. [MASSIVE source and license](https://github.com/alexa/massive) · [SLURP English source](https://aclanthology.org/2020.emnlp-main.588/) · [WebLINX](https://mcgill-nlp.github.io/weblinx/)

### Connect a Google Form you already opened

1. In Chrome or Edge, open Extensions, enable Developer mode, then choose Load unpacked. Select D:\jarvis\browser-extension.
2. Reload JARVIS once. Open a respondent Google Form and click JARVIS Google Forms in the browser's extensions menu on that tab. Its badge reads ON.
3. In JARVIS, say "complete this Google Form." Review the answers in the original tab. Say "submit it" or select Review submission to approve sending.
4. Changing tabs preserves your selection. Navigation, tab closure, or restarting the browser may require selecting the form again. Sign-in, verification prompts, and unanswered personal questions require user input.
