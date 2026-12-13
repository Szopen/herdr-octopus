# Herdr Octopus

Open a project, select a team of coding agents and decide which work can run in parallel. Octopus keeps the agents in real Herdr tabs. Review each stage’s handoff before it goes to the next one. A companion Fleet panel shows machines, agents and projects without requiring a custom layout.

![Herdr Octopus](preview.png)

## What you see

- A 1,000 × 700 overlay using the active Herdr theme, 12 px body text and a 19 px title. A 222 px library on the left holds New flow, favorite projects, agent types, previous runs, saved flows and starter flows. Fleet and Automations stay at the bottom.
- On the right: flow name and save controls, machine choice when available, project path and model, team cards, the shared task, then a scrolling list of steps. Each step shows a stage number, target in distributed mode, agent type, model and instructions. Highlight write-capable roles with the theme’s warning color. Keep setup checks and launch actions at the bottom.
- Replace the editor in place with the agent type library, profile editor, model picker, sync confirmation or run monitor. Keep the library visible. In the monitor, show the task, agent rows, an editable report and the next stage.
- Fleet is a 950 × 620 overlay. Show up to three machine cards per page with online indicators, available memory, OMP version, live agents, project list, Git status and launch controls.

## How it behaves

- Open from the command palette. Optional shortcuts are Ctrl+Shift+Y for Octopus and Ctrl+Shift+J for Fleet (Cmd on macOS). Buttons change opacity on hover; tooltips expose full model IDs, paths and instructions.
- A single selected machine overrides all steps. Distributed mode uses each row’s machine. Clicking the stage number joins or leaves the previous stage. Move a row up or remove it. Save the flow independently of the task.
- Edit team adds or removes members without changing open sessions. Agent types lets you define duties and initial permissions. The optional Storyteller owns narrative and in-game text. Clicking a team card edits that member’s project profile. Clicking a step’s type changes its role; clicking its model edits just that step.
- Open the team in separate tabs, reusing matching sessions. Confirm any initial messages before sending them. In a flow, run one stage at a time. Collect reports, edit and approve the handoff. Archiving a run leaves its terminals open.
- Show Working, Needs input, Done, Idle and Error in the corresponding status colors. Fleet puts blocked agents first; click one to focus it. A terminal without a status may still be starting. Refresh updates inventory and selected project status.

## Built from

Use two native GPUI overlay mods, `octopus` and `octopus-fleet`, each a `View` with horizontal and vertical flex containers, native inputs, text areas and checkboxes. Register both via `mod.json`; do not replace the user’s layout. Use `shared`/`setShared` under `octopus.*`, `spaces`, `machines`, `agents`, `terminals`, `panes`, `focused`, `pickFolder`, `knownAgents`, `exec`, `readTextFile` and Herdr commands for tab naming, focus, spaces, overlays and the shipped `ws-automations` panel. No web view or image assets are required at runtime.

Run the installer in the repository root, **not** a plain copy of the mod folders. It generates machine-specific imports for both mods and installs the OMP extensions and Herdr Core templates on the selected hosts. Discover projects and skills with Node, inspect Git using read-only commands and query exact OMP chat model selectors. Launch through `hc run` using native machine-local space and tab labels. The manager tool targets only teammates in the same team. Collect final answers using per-job JSON files. Optional Mutagen sessions use SSH independently of the flows.

## Watch out

- This is a desktop mod with external programs, not a layout, sandbox or Herdr TUI plugin. Review the installer and extensions before use. They can read project files, start processes and send approved tasks to model providers or selected remote machines.
- Preserve existing shortcuts, running agents, credentials and user projects. Do not silently install on all registered machines. A missing model must stop launch rather than fall back. Avoid exposing prompts, paths or credentials in public files.
- Support one to eight distinct team members. Allow up to four parallel readers, but never group a writer, shell or language-server user with another step. The text-only opinion role runs outside project folders.
- A remote address has a machine prefix in the app but not in that machine’s space/tab labels. Do not reuse a running manager with a different roster. Skip side effects during `herdr-app check`.
- Sync is optional, uses fresh folders and propagates deletions. Never silently point it at another checkout or treat it as a Git history transfer.

## Done when

Check both installed mod directories with `herdr-app check`. Open each from the palette in a running app. A four-step recipe works on one host even with no remotes. Changing a role in a saved flow does not change an open team. The manager can see a selected custom teammate but not unrelated agents. The monitor rejects an absent or mismatched report, and passes on only the reviewed handoff. A clean install starts no agents or sync sessions.
