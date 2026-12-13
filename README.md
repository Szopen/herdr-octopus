# Herdr Octopus

**Multi-agent development on one computer or across your fleet.**

Run a team of [Oh My Pi](https://github.com/can1357/oh-my-pi) agents from [Herdr Desktop](https://herdr.dev/). Give a manager one goal, or decide exactly which agent runs on which computer. Watch their progress in one live diagram and open any agent’s terminal from its card.

[Install](#install) · [Manager-led teams](#manager-led-teams) · [Distributed flows](#distributed-flows) · [Fleet](#connect-more-computers) · [Project sync](#project-sync) · [Troubleshooting](#troubleshooting-and-verification)

![A tutorial flow across three computers: the local Planner sends work to Designer on studio and Reviewer on build in parallel, then Storyteller writes the copy and Test Designer checks it locally](overview.png)

*Five agents, four stages, three computers.* The two reviews run together. You approve their combined report before the writer starts. Select a single computer instead and the same flow runs entirely there.

| What you want to do | Choose | Where work runs |
| --- | --- | --- |
| Let a manager split a goal and ask for revisions | **Team** | Up to eight agents on one local or remote computer |
| Repeat a procedure with a human check between stages | **Staged flow** | One selected computer for every step |
| Run independent reviews on different computers | **Staged flow → Distributed** | Only the computers assigned to steps |
| Keep working files available on other machines | **Project sync** | Optional, separate from where agents run |

A second computer is never required. Connecting a machine does not assign work to it. Installing Octopus starts no agents, automations or file synchronization.

## Install

Use Herdr **Desktop**, not the standalone Herdr TUI. Launch Herdr once first. Install Git, [Node.js 22+](https://nodejs.org/), Herdr Core (`hc`) and OMP. Sign in to an OMP provider on each computer that will run agents. On Windows, use native executables, not `.cmd` wrappers.

```sh
git clone https://github.com/Szopen/herdr-octopus.git
cd herdr-octopus
hc --version
omp models --json --no-extensions
node install.mjs --root "~/Projects" --keys
```

Replace `~/Projects` with the parent directory of your checkouts. Without `--root`, Fleet scans the immediate children of your home folder. The installer uses the configured OMP default if it resolves to an exact chat model, or the only available model. If it cannot choose unambiguously, copy a `selector` from the model list and run:

```sh
node install.mjs --root "~/Projects" --model "provider/model-id" --keys
```

Replace `provider/model-id` with the actual selector. Run `node install.mjs --help` for options, including `--effort`, `--project`, and executable path overrides. No `npm install` is needed. **Run the installer rather than copying `mods/`**: it creates the host configuration, installs extensions and renders Herdr Core templates for your machine.

Open the command palette and search for **Octopus: Teams and workflows**, **Octopus: Fleet** or **Octopus: Overview**. With `--keys`, Octopus adds **Ctrl+Shift+Y**, Fleet adds **Ctrl+Shift+J** and Overview adds **Ctrl+Shift+H** (Cmd instead of Ctrl on macOS) if the shortcuts are free. Existing bindings win. You can also open the panels from a terminal:

```sh
herdr-app do mod.open --name octopus
herdr-app do mod.open --name octopus-fleet
herdr-app do mod.open --name octopus-overview
```

## Manager-led teams

![A seven-agent team on the studio computer, with one manager connected directly to six specialists](team.png)

**Let the manager coordinate.** Select **Team**, one machine and a project folder. Add the roles you need under **Edit team**. Enter one goal and click **Send to Manager**, or leave it blank and click **Open team** to work in tabs. Only the manager gets the goal. The manager can give different assignments to any or all teammates at once, skip roles, wait for a dependency and ask for revisions. The order of cards is not an execution order. Tool approvals still happen in the relevant terminal.

> Have Storyteller draft the tutorial and Designer check the layout in parallel. Send the agreed copy to Developer, then ask Reviewer to check it.

The manager’s `team` tool can only address the selected peers on this machine. A busy or blocked peer is skipped, not interrupted. Check an unconfirmed delivery before retrying. Reopening a matching team reuses its sessions. **+ New team** starts a separate set with the latest profiles and tools.

<details>
<summary>See the Team editor with one remote computer selected</summary>

![Team editor with a manager, three specialists, individual models, access levels and a goal ready to send](preview.png)

</details>

**Already saved a flow?** Select one machine, then **Use flow as team** and confirm. This replaces the project roster and the matching profiles, copies step notes into the role instructions, and enables the manager’s `team` tool. It starts no agents and leaves the staged flow intact. Use 2–8 distinct project roles including Agent Manager; the text-only Second Opinion is not a project role. Choose **Staged flow** when you want to review each handoff yourself.

### Watch agents in Overview

Click **Overview** in the editor, run monitor or Fleet, or press **Ctrl+Shift+H**. **Live overview** shows agents on configured machines, including independent sessions. A spinning ring means **Working**; **Needs input** means the agent is waiting for you. Select a live card to open its terminal. Hover for the step instructions, error or current terminal title.

- **Flows** shows a run from left to right. Parallel branches meet before the next stage. Queued steps have dashed outlines. Opening Overview from a run selects that run; the editor also offers **Flow preview** without starting any agents.
- **Teams** connects each manager to the team’s live members. These arrows show team structure, not a claim that messages were sent.
- **Back** returns to the underlying panel. Status comes from Herdr, not a timer or a model call. Herdr can change Done to Idle after you view the terminal. Use **Collect reports** in the run monitor to review actual results.

### Customize the team

- **Edit team → Storyteller → + Add → Save roster** adds a fifth agent responsible for the story, character voices, dialogue, quest text and localization. Remove Designer first if you want four people instead. Storyteller is editable; it starts with edit and write tools subject to approval, without shell access.
- **Agent types → + Create role** lets you name a role, define its responsibilities and choose read-only or approval-gated editing tools. Teams can contain 1–8 distinct roles. Custom roles are available across projects. Saved flows keep their own copy.
- **Click a member card** to set its instructions, initial message, skill selection, tool allowlist, approval policy, exact model and reasoning level. A blank initial message leaves the teammate waiting for a task. The team launcher asks for confirmation before sending initial messages.
- **Click a step’s role** to replace it or create a type. Check the step instructions: changing roles preserves the instructions and resets its profile. Click the model beside the role to customize only that step. Team profiles do not leak into flows.
- **Model priority:** agent override → project default → machine default. The picker queries the selected machine’s OMP catalog. Launches use `--model` and, when specified, `--thinking`. An unavailable model or unsupported reasoning level stops the launch rather than silently selecting another model.
- **MCP access:** choose **Tools → MCP access → On** for one role, or add `--mcp` to the install command to enable it by default on every configured host. **Off** overrides that default. Octopus uses the servers already configured in OMP on the target computer. It does not copy server credentials. MCP tools may read, change or transmit data even for a role without file editing tools. Only enable trusted servers. Parallel flow stages expose only MCP tools declared read-only. OMP approvals and server permissions still apply.

## Distributed flows

**Try a four-step flow without a repository.** Choose **Brainstorm**, enter a task and click **Check setup**. This checks availability without prompting a model. **Start first stage** launches three independent Second Opinion agents. They use the supplied text, not your project files. When they finish, **Collect reports**, edit the handoff, then **Approve and continue**. The fourth agent receives the task and your reviewed handoff. Model calls use your own provider account and may incur charges.

**Choose the computers.** To run all four steps on a remote, select that computer above the project path. For a split run, select **Distributed**, then click the machine on each row. A project-aware agent reads its own checkout. A handoff transfers a report, not source files or uncommitted changes.

### Build a reusable flow

Choose **New flow** or edit a starter. Add a stage or parallel step, click its number to change grouping, and move or remove rows. Equal numbers run together. A stage permits up to four parallel readers. Agents with write, shell or language-server tools run in a stage of their own. Saving stores step settings and paths, not the shared task. Archiving a run does not close its terminals.

## Connect more computers

![Octopus Fleet with three connected computers, their operating systems, memory and agent counts](fleet.png)

Register trusted SSH machines in Herdr Core first. Each remote needs macOS or Linux, Node.js 18+, Git, `hc` and an authenticated OMP installation. Use the names shown by `hc machine ls`. Only machines passed with `--remote` are configured. Each host’s options follow its name; local options come first.

```sh
hc machine ls
node install.mjs --keys --root "~/Projects" --project "Game=~/Projects/game" \
  --remote studio --root "~/Projects" --project "Game=~/Projects/game" \
  --remote build --root "~/Work" --project "Game=~/Work/game"
```

If the hosts use different providers, put `--model "provider/model-id"` in each host’s option group. Quoted `~/` paths are expanded on the target machine. `--project` adds a favorite; it neither clones nor copies a repository.

**Fleet** shows connectivity, OMP versions, free RAM, running agents and the selected checkout’s Git status. Pick the project under `studio` and click **Team** to run a whole team there while you work locally. You can also open a shell or start an individual OMP session with a specific model. Check the branch and revision on each host before sharing work.

### Project sync

File sync and agent placement are independent. Prefer separate Git checkouts when you need separate histories or branches. For a live shared working tree, install [Mutagen](https://mutagen.io/) on the controller and make `mutagen` available to Herdr on `PATH`, set `MUTAGEN_PATH`, or pass `--mutagen` with the absolute executable path at install time. Use direct, noninteractive OpenSSH connections with verified host keys, `ssh` and `scp`; custom `hc --via` transports are not supported for sync.

1. On one machine select a non-hidden Git working-tree root directly inside its configured `--root`. Do not use a symlink. Make sure all configured roots exist.
2. Open **Project sync** and review the machines and files before confirming. This creates **new** folders under `Herdr-Sync` on the other configured machines. Existing clones are never reused. Each copy starts with an empty Git history.
3. **Refresh** and choose **Use paths** once every link is ready. Changes **and deletions** propagate in both directions. Resolve conflicts manually. **Stop** ends the sync group but keeps the files. Stop groups before changing SSH registrations or uninstalling. A failed start can leave reserved folders behind.

Sync excludes Git metadata, hidden files, symlinks, common build outputs and several credential patterns. See the [actual exclusions](runtime/sync.mjs). This is **not** a secret scanner or backup. Review untracked files and keep private material outside the project. Closing a flow or Herdr does not stop sync.

### Optional automations

Add `--automations` to install three **disabled** Herdr Workspaces examples: weekday planning when Git changes, a test plan after the daily plan, and review when a task enters review. Open **Automations**, inspect the trigger, project and permissions, then enable only those you want.

## Data, updates and removal

Octopus runs local programs and can run programs on selected remote hosts through `hc`. Tool restrictions are not an OS sandbox. Read the role instructions and enable only trusted skills and tools. Prompts, outputs and project data may reach your chosen provider. Never put secrets in saved instructions or handoffs.

- Desktop mods: `octopus`, `octopus-fleet` and `octopus-overview` under `~/.config/herdr-app/mods/` (or `HERDR_APP_HOME/mods/`). Herdr stores profiles, paths, recipes, tasks and recent runs in its shared state under `octopus.*`.
- Per host: `~/.herdr/octopus/` contains the generated configuration, OMP extensions, reports and the install manifest. Each report keeps up to 5,000 characters of the final response; use the terminal for longer output. Herdr Core templates are `octopus-*.md` under its configured templates folder. The optional automation files go in `~/.herdr/automations/` on the controller.
- **Update:** pull the repository and repeat your original install command with the same host order, project roots, favorites and options. Append new hosts at the end. Replaced managed files are backed up under `~/.herdr/octopus/backup-*`. The installer refuses to overwrite unrelated files.
- **Remove:** stop sync, disable automations and close any Octopus agents you no longer need. Review `.install-manifest.json` under the runtime folder on each machine. Remove only the listed Octopus files and optional bindings you added. Preserve any reports or backups you want, then remove the runtime folder. Do not delete Herdr’s shared state or your projects.

## Troubleshooting and verification

- **The manager only writes a plan:** use **Team**, not a Manager step in a staged flow. Check that the manager’s card shows **Dispatch**, that the team includes a peer and that the manager has the `team` tool. After changing profiles, choose **+ New team** to load them.
- **An existing team still shows an old tool error:** OMP loads extensions at startup. Start a new team after upgrading, or restart the affected sessions. Before resending a task, check the recipient’s status and terminal to avoid duplicate work.
- **No model or missing skill:** check OMP sign-in and `omp models --json --no-extensions` on the target. Refresh the picker or reselect the skill there. Skills are resolved on that host, not transferred.
- **Missing report:** open the step’s terminal and check for an approval, cancellation or error. Only a completed final response becomes a handoff.
- **Missing panel or template:** run `hc templates --json` and `herdr-app check` on each installed mod folder. Check `herdr-app status` for loading errors. Verify that the installer and the running app use the same home directories.
- **Development:** `node --test test/workflows.test.mjs` exercises routing, roster changes, launch permissions, exact model selection, handoffs and sync readiness using temporary host settings. It does not contact a model or a remote.

See [RECIPE.md](RECIPE.md) for the native panel design and behavior.
