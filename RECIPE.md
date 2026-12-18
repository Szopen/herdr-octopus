# Herdr Octopus

Open a project, select a team of coding agents and decide which work can run in parallel. Octopus keeps the agents in real Herdr tabs. Review each stage’s handoff before it goes to the next one. A companion Fleet panel shows machines, agents and projects without requiring a custom layout.

![Herdr Octopus](preview.png)

## What you see

- Workshop opens in a full Herdr tab. The shortcut returns to the open tab. Switch between Agents, Flows and Pipelines without losing a draft. The 222 px library on the left shows only the current section’s projects, templates or runs.
- Agents shows favorite projects, member cards and an optional goal addressed only to the manager. Fleet and Automations stay at the bottom. Flows shows a scrolling list of stages with targets, roles, models and instructions. Pipelines connects workflows as nodes and shows the selected node’s agents. Keep setup checks and launch actions at the bottom.
- Give the agent type library, profile editor, CLI settings, model picker, step editor and sync confirmation a full page without the sidebar. Keep the library visible in the run monitor. Show the run title, task folder, agent rows, editable report and next stage. Generated files for a run share one task folder per machine, with separate step directories.
- Fleet is a 950 × 620 overlay. Show up to three machine cards per page with online indicators, available memory, installed agents and versions, live agents, project list, Git status and launch controls.
- Overview is a 1,060 × 680 live diagram. Show status totals above tabs for live activity, agents, flows, pipelines and an editor preview. Draw arrows between stages, joining parallel results before the next fork. Draw team membership separately from flow dependencies. Give each 196 × 82 card its role, machine, terminal address and state.

## How it behaves

- Open from the command palette. Optional shortcuts are Ctrl+Shift+Y for Octopus, Ctrl+Shift+J for Fleet and Ctrl+Shift+H for Overview (Cmd on macOS). Buttons change opacity on hover; tooltips expose full model IDs, paths and instructions.
- Open Mission Control as a tab or preview the draft in an overlay. Working agents show a spinning ring; blocked agents use the attention color. Select a card to inspect its agent, peek or focus the terminal, edit the profile or assign skills. Draft edits return to the editor.
- Skills on team members and steps opens the target machine’s catalog. The wand expands short notes into field text. Neither action launches a team.
- New flows and pipelines default to Auto. Saved templates retain the selected mode. Auto advances only on matching final reports while Mission Control stays open. Loop is opt-in and passes the final handoff to a fresh first stage. Pause for review, stop repeating after this cycle or archive to prevent future launches.
- A single selected machine overrides all steps. Distributed mode uses each row’s machine. Clicking the stage number joins or leaves the previous stage. Move a row up or remove it. Save the flow independently of the task.
- Edit team adds or removes members without changing open sessions. Agent types lets you define duties and initial permissions. The optional Storyteller owns narrative and in-game text. Clicking a team card edits that member’s project profile. Clicking a step’s type changes its role; clicking its model edits just that step.
- Open the team in separate tabs, reusing matching sessions. Confirm saved initial messages before sending them. The manager can dispatch independent assignments to any subset of teammates without a stage gate. Keep file ownership disjoint and never interrupt a busy or blocked peer. Convert a compatible flow into a project team only on confirmation. With Auto off, collect reports, edit and approve each handoff. Archiving a run leaves its terminals open.
- Show Working, Needs input, Done, Idle and Error in the corresponding status colors. Fleet puts blocked agents first; click one to focus it. A terminal without a status may still be starting. Refresh updates inventory and selected project status.

## Built from

Use native GPUI mods `octopus`, `octopus-fleet` and `octopus-overview` without replacing the user’s layout. The overview also runs as a Mission Control tab. Render live state from Herdr, draw arrows with `PathBuilder` and show a native spinning indicator for working nodes. Keep unsaved drafts in the editor and preview overlay, never in persistent tab props. Automatic runs check outstanding report files without scraping terminal screens.

Run the installer in the repository root, **not** a plain copy of the mod folders. It generates machine-specific imports for all three mods and installs the agent adapters, OMP extensions and Herdr Core templates on the selected hosts. Discover projects and skills with Node, inspect Git using read-only commands and query each agent’s exact model catalog. Ask the adapter on the target machine for the command, then launch through `hc run` using native machine-local space and tab labels. The manager tool targets only teammates in the same team. Collect final answers using per-job JSON files. Optional Mutagen sessions use SSH independently of the flows.

## Watch out

- This is a desktop mod with external programs, not a layout, sandbox or Herdr TUI plugin. Review the installer and extensions before use. They can read project files, start processes and send approved tasks to model providers or selected remote machines.
- Preserve existing shortcuts, running agents, credentials and user projects. Do not silently install on all registered machines. A missing model must stop launch rather than fall back. Avoid exposing prompts, paths or credentials in public files.
- Support one to eight distinct team members. Allow up to four parallel readers, but never group a writer, shell or language-server user with another step. The text-only opinion role runs outside project folders.
- A remote address has a machine prefix in the app but not in that machine’s space/tab labels. Do not reuse a running manager with a different roster. Skip side effects during `herdr-app check`.
- Sync is optional, uses fresh folders and propagates deletions. Never silently point it at another checkout or treat it as a Git history transfer.

## Done when

Check all three installed mod directories with `herdr-app check`. Open each from the palette in a running app. A four-step recipe works on one host even with no remotes. Overview shows parallel branches, a working spinner and the correct target for each card. Changing a role in a saved flow does not change an open team. The manager can see a selected custom teammate but not unrelated agents. The monitor rejects an absent or mismatched report, and passes on only the reviewed handoff. A clean install starts no agents or sync sessions.
