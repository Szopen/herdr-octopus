# Herdr Octopus

**Multi-agent development on one computer or across your fleet.**

Run agents from [Herdr Desktop](https://herdr.dev/). Give a manager a goal, arrange individual agents into a **flow**, or connect reusable flows into a **pipeline**. Follow the run in [Mission Control](#mission-control) and open an agent’s terminal from its card.

[Install](#install) · [Agents](#agents) · [Teams](#manager-led-teams) · [Flows](#flows) · [Pipelines](#pipelines) · [3D example](#3d-model-production) · [Fleet](#connect-more-computers) · [Project sync](#project-sync) · [Troubleshooting](#troubleshooting-and-verification)

![A tutorial flow across three computers: the local Planner sends work to Designer on studio and Reviewer on build in parallel, then Storyteller writes the copy and Test Designer checks it locally](overview.png)

*Five agents, four stages, three computers.* The two reviews run together. Auto sends both final reports to the writer. Turn Auto off to review them first. The same flow can run on one computer.

| What you want to do | Choose | Where work runs |
| --- | --- | --- |
| Let a manager split a goal and ask for revisions | **Agents** | Up to eight agents on one local or remote computer |
| Arrange agents into stages, with optional parallel reviews | [Flows](#flows) | One computer or [distributed](#distributed-flows) |
| Pass a report or file from one flow to the next | [Pipelines](#pipelines) | One computer and workspace for the whole pipeline |
| Repeat the procedure with feedback from the last stage | **Loop** with manual review or **Auto** | Single machine or distributed |
| Keep working files available on other machines | **Project sync** | Optional, separate from where agents run |

A second computer is never required. Connecting a machine does not assign work to it. Installing Octopus starts no agents, automations or file synchronization.

## Install

Use Herdr **Desktop**, not the standalone Herdr TUI. Launch Herdr once first. Install Git, [Node.js 22+](https://nodejs.org/), Herdr Core (`hc`) and at least one agent: OMP 19 or newer, or Claude Code 2.1.112 or newer. Sign in to each agent on every computer that will run it. On Windows, use native executables, not `.cmd` wrappers.

```sh
git clone https://github.com/Szopen/herdr-octopus.git
cd herdr-octopus
hc --version
node install.mjs --root "~/Projects" --keys
```

Replace `~/Projects` with the parent directory of your checkouts. Without `--root`, Fleet scans the immediate children of your home folder. The installer finds OMP and Claude Code on each computer. OMP is the default agent when it is installed; pass `--agent claude` to make Claude Code the default. An agent older than its minimum version is left out with a warning; if it would have been the default, the installer stops and says what to do. For OMP the installer uses the configured default model if it resolves to an exact chat model, or the only available model. If it cannot choose unambiguously, copy a `selector` from `omp models --json --no-extensions` and run:

```sh
node install.mjs --root "~/Projects" --model "provider/model-id" --keys
```

Replace `provider/model-id` with the actual selector. Claude Code has no model list, so its default model is always named:

```sh
node install.mjs --root "~/Projects" --agent claude --model sonnet --keys
```

Use an alias (`fable`, `opus`, `sonnet`, `haiku`) or an exact model ID. Run `node install.mjs --help` for options, including `--effort`, `--project`, and executable path overrides. No `npm install` is needed. **Run the installer rather than copying `mods/`**: it creates the host configuration, installs the agent adapters and renders Herdr Core templates for your machine.

Open the command palette and search for **Octopus: Teams and workflows**, **Octopus: Fleet** or **Octopus: Overview**. With `--keys`, Octopus adds **Ctrl+Shift+Y**, Fleet adds **Ctrl+Shift+J** and Overview adds **Ctrl+Shift+H** (Cmd instead of Ctrl on macOS) if the shortcuts are free. Existing bindings win. You can also open the panels from a terminal:

```sh
herdr-app do mod.open --name octopus
herdr-app do mod.open --name octopus-fleet
herdr-app do mod.open --name octopus-overview
```

## Agents

Mix [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP) and [Claude Code](https://claude.com/claude-code) in a team or flow. Choose a managed agent in the model picker, above the model list. The machine supplies the default, a project can override it, and a team member or flow step can override that. [Flow steps](#build-a-reusable-flow) can also run Codex, AGY or a custom CLI.

| | OMP | Claude Code |
| --- | --- | --- |
| Model list | From `omp models` on that computer | Aliases, or an exact model ID you type |
| Tool limits | Per tool | Per tool |
| Your own MCP servers | Off, read-only tools only, or all | Off or all |
| Skills | Discovery, selected only, or off | Discovery plus selected, or off |

- **Mixing agents.** A team or a flow can use both. The manager’s `team` tool works on either agent and can address teammates on either.
- **Switching a role’s agent.** Tools the new agent does not have are left out and named on the Tools page. An approval or skill setting it does not have must be chosen again before you can save; nothing is replaced for you.
- **Approval on every tool.** On Claude Code this cannot be combined with your own MCP servers, because their tools could run without a prompt. Switch MCP access off for that role, or use approval for writes.
- **Reports.** If Claude Code ends a turn while background work is still running, such as a development server, its report is collected as an interim report and marked as such. Collect again after that work has finished to get the final text.
- **Claude Code model IDs** cannot be checked before launch. A wrong ID shows as an error in that agent’s terminal.
- **Session files.** For each launch Octopus writes that agent’s settings under `~/.herdr/octopus/sessions/` on the computer where it runs, and removes them a day after its terminal has closed. Octopus does not change your own agent settings or the project folder.
- **Claude Code prompts.** A folder Claude Code has not seen shows its trust prompt in the terminal. Once you trust a folder, its own `.claude/settings.json` still loads, and hooks defined there run in every role. Octopus sets each session to keep asking before edits, shell commands and web access, even if that file allows them. Because each Octopus session keeps asking, a “don’t ask again” answer, which Claude Code saves to `.claude/settings.local.json` in the project, does not stop those prompts in later Octopus sessions.
- **Windows.** Claude Code on a Windows controller is untested.

### External CLI agents and AGY images

In **Agents**, select the machine and project folder, then **CLI agents → AGY Image**. Install and sign in to Antigravity CLI (`agy`) on that machine first. Optionally choose **AGY models**, enter an image brief, and click **Launch**. For example: “Generate a square game icon of a brass compass on a navy background, no text.” Review the result in the AGY tab. The preset requests a real image in AGY’s conversation artifacts and its file path, not a project edit. Image availability and charges depend on the account and model.

For another interactive agent choose **+ Custom**. Enter its name, executable on the selected computer (native `.exe` on Windows), arguments as a JSON array, and optional instructions. Use exactly one `"{prompt}"` element, for example `["--prompt-interactive","{prompt}"]`. Octopus passes the instructions and task as a single argument without a shell. **Save preset** remembers the configuration for that machine, not the task. Do not store secrets in arguments or instructions.

To make a teammate, add a role such as Image Artist under **Edit team**, save the roster, then click **CLI** beside the role and **Save and assign**. Each assignment keeps a project-specific copy. Open a new team and confirm the initial role introduction. **Edit CLI → Restore managed agent** brings back the previous managed profile. Existing sessions are unchanged.

Only use trusted programs. External agents use their own permissions, skills, hooks and MCP servers, not Octopus tool restrictions. The manager runs on OMP or Claude Code. Dispatch to an external teammate requires an interactive CLI that reports status via OSC 7501 (supported by AGY); a busy or unreported terminal cannot receive assignments. In a flow, use a non-interactive CLI that prints its result and exits.

## Manager-led teams

![A seven-agent team on the studio computer, with one manager connected directly to six specialists](team.png)

Workshop opens as a full Herdr tab. The palette and shortcut return to an open Workshop. Under **Agents**, choose **+ Create agent** to define a role or **Agent types** to browse existing ones. Role, team, profile and CLI editors use the full page. Switch to Mission Control or another tab without closing your draft.

Workshop keeps separate libraries for **Agents**, **Flows** and **Pipelines**. Switching sections keeps your draft in each until you close Workshop. Save a flow or pipeline before closing to reuse it later.

**Let the manager coordinate.** Select **Agents**, one machine and a project folder. Add the roles you need under **Edit team**. Enter one goal and click **Send to Manager**, or leave it blank and click **Open team** to work in tabs. Only the manager gets the goal. The manager can give different assignments to any or all teammates at once, skip roles, wait for a dependency and ask for revisions. The order of cards is not an execution order. Tool approvals still happen in the relevant terminal.

> Have Storyteller draft the tutorial and Designer check the layout in parallel. Send the agreed copy to Developer, then ask Reviewer to check it.

The manager’s `team` tool can only address the selected peers on this machine. A busy or blocked peer is skipped, not interrupted. Check an unconfirmed delivery before retrying. Reopening a matching team reuses its sessions. **+ New team** starts a separate set with the latest profiles and tools.

<details>
<summary>See the Team editor with one remote computer selected</summary>

![Team editor with a manager, three specialists, individual models, access levels and a goal ready to send](preview.png)

</details>

**Already saved a flow?** Select one machine, then **Use flow as team** and confirm. This replaces the project roster and the matching profiles, copies step notes into the role instructions, and enables the manager’s `team` tool. It starts no agents and leaves the staged flow intact. Use 2–8 distinct project roles including Agent Manager; the text-only Second Opinion is not a project role. Choose **Flows** when you want to review each handoff yourself.

### Mission Control

Choose **Mission Control** in Octopus to open the graph in a regular Herdr tab. You can switch to another tab while it monitors your runs. Use **Preview** to inspect an unsaved team or flow without leaving the editor. **Ctrl+Shift+H** still opens the overlay.

Select a card to inspect its status, focus or peek at a live terminal, or edit an Octopus profile and its skills. A spinning ring means **Working**; **Needs input** means the agent is waiting for you. Independent terminals have no Octopus profile. A team edit applies to new sessions; choose **+ New team** to use it immediately without interrupting the old one. Editing an upcoming step pauses Auto. Save the change and resume in the run monitor. A step with no remaining launches opens a copy for a future run. No edit changes a running agent’s permissions.

- **Flows** shows a run from left to right. Parallel branches meet before the next stage. Queued steps have dashed outlines. Opening Overview from a run selects that run; the editor also offers **Flow preview** without starting any agents.
- **Pipelines** shows one node per workflow. Select a node to see its stages and agent cards. **Open saved pipeline** returns to the template in Workshop, not the running agents.
- **Agents** shows independent agents and connects each manager to the team’s live members. These arrows show team structure, not a claim that messages were sent.
- **Back** returns to the underlying panel in overlay mode. Status comes from Herdr. Herdr can change Done to Idle after you view the terminal. Use **Collect reports** in the run monitor to review actual results.

In **Flows** and **Pipelines**, select a run in the left list. **Hide runs** gives the graph more room. **Copy prompt** copies the full text, including line breaks. **Run again** opens a new Workshop draft with the original steps and prompt, even if the template has changed. Edit the prompt, then start the new run. In Workshop, **Expand** opens a full-page editor for the prompt or a stage’s instructions.

**Archive** stops automatic advancement without closing terminals. Find the run under **Archived** and choose **Restore** to bring it back. Unfinished runs return paused. **Delete run** removes a finished or archived history record after confirmation. It does not delete output files or saved templates.

### Customize the team

- **Edit team → Storyteller → + Add → Save roster** adds a fifth agent responsible for the story, character voices, dialogue, quest text and localization. Remove Designer first if you want four people instead. Storyteller is editable; it starts with edit and write tools subject to approval, without shell access.
- **Agent types → + Create role** lets you name a role, define its responsibilities and choose read-only or approval-gated editing tools. Teams can contain 1–8 distinct roles. Custom roles are available across projects. Saved flows keep their own copy.
- **Click a member card** to set its agent, instructions, initial message, skill selection, tool allowlist, approval policy, exact model and reasoning level. A blank initial message leaves the teammate waiting for a task. The team launcher asks for confirmation before sending initial messages.
- **Skills** on a member or flow step opens the selected machine’s skill picker. Search the project and installed skills, or opt into **Skill Hub** to assign skills from `~/.skills-manager/skills` without enabling them globally. **Selected only** is available on OMP. **Discovery** adds your selections to the agent’s normal discovery. Second Opinion stays text-only.
- **Click a step’s role** to replace it or create a type. Check the step instructions: changing roles preserves the instructions and resets its profile. Click the model beside the role to customize only that step. Team profiles do not leak into flows.
- **Agent and model priority:** agent override → project default → machine default. The agent and its model are chosen together. The picker queries the selected machine’s catalog for that agent. An unavailable model or unsupported reasoning level stops the launch rather than silently selecting another model.
- **MCP access:** choose **Tools → MCP access → On** for one role, or add `--mcp` to the install command to enable it by default on every configured host. **Off** overrides that default. Octopus uses the servers already configured in that agent on the target computer. It does not copy server credentials. MCP tools may read, change or transmit data even for a role without file editing tools. Only enable trusted servers. In parallel flow stages OMP exposes only MCP tools declared read-only. Claude Code cannot filter them, so its parallel steps run without your MCP servers; the message line and the run monitor say so when that happens. The agent’s approvals and server permissions still apply.

### Draft text with the wand

In **Pipelines**, write the task below **Run title** and click the wand beside it. For Codex, AGY and custom CLI steps, use the wand next to the description in the flow or under **Step instructions** in the editor. The project’s writing model expands the text in place without starting the workflow. Click the undo arrow to restore the original.

Write a few words, then click the wand beside a team goal, task, step, role description, instructions, initial message or collected handoff. It sends the field text to the indicated machine and model to expand it in the original language. Review the result before saving or sending. The wand does not launch a team or advance a stage. Provider charges may apply; keep secrets out of these fields. OMP requires 19.2 or newer. Claude Code requires 2.1.286 or newer and credentials usable in bare mode, such as `ANTHROPIC_API_KEY`; a subscription login alone is insufficient.

## Flows

A **step** is one agent’s assignment. Steps with the same number form a **stage** and run together. The next stage waits for every final report.

**Try it without a repository:** In **Flows → Starter flows**, choose **Brainstorm**. Enter a task and click **Check setup** to check availability without prompting a model. **Start first stage** launches three Second Opinion agents that use the supplied text, not project files. Auto passes their reports to a fourth agent for a single plan. Model calls use your provider account and may incur charges.

### Build a reusable flow

1. Choose **+ New flow** or open a starter. Give it a name and select a computer and workspace.
2. Use **+ Stage** for a step that depends on the previous result, or **+ Parallel** for another reader in the same stage. Click the stage number to change the grouping. Up to four readers can run together. Agents with write, shell or language-server tools need their own stage.
3. Click the role to change it. Click the agent or model to set instructions, input and output. **Managed → Edit managed profile** opens OMP or Claude Code settings, tools and skills. **Codex**, **AGY** and **Custom CLI** use their own permissions and billing. Second Opinion stays managed and text-only.
4. **Apply step** changes the draft. **Save** creates a template; **Update** saves changes to an existing one. To make a separate version, change its name and choose **Duplicate**. The template keeps the steps and paths, not the task or run title.
5. Enter the task, optionally [expand it with the wand](#draft-text-with-the-wand), then choose **Preview**, **Check setup** and **Start first stage**.

For a custom CLI, use a trusted executable and a JSON argument list such as `["--prompt","{prompt}","--out","{output}"]`. Placeholders occupy whole arguments; `{input}` and `{model}` are also available. Add `{file}` to pass a separate **Reference file** alongside the preceding artifact. Save a path relative to the project on the selected host. **Check setup** verifies that the file exists. Never put credentials in saved arguments. Flows with CLI or file settings cannot be converted into teams.

### Distributed flows

Select one computer above the project path to run every step there. For a split run, select **Distributed**, then click the machine on each row. A project-aware agent reads its own checkout. Reports can cross machines; source files and uncommitted changes do not travel with them. Keep steps that exchange generated files on the same computer. See [Project sync](#project-sync) for shared working files.

### Auto and Loop

New flows and pipelines start with **Auto** on. Turn it off before starting to review each handoff yourself. Saved templates remember your choice. **Loop** stays off by default.

- **Auto** opens Mission Control and sends each stage’s final reports to the next stage without human review. Keep that tab open; switching tabs is fine. Missing or interim reports do not advance the flow. Tool approvals still happen in the agent terminal. If a launch fails or a report is invalid, inspect the run before resuming.
- **Pause Auto** to collect and edit a handoff, then **Approve and continue** to send your edits. **Resume Auto** uses the original reports instead. Closing the tab suspends monitoring; reopening it can resume automatic runs. Pause or archive before closing if you do not want this.
- **Loop** sends the last stage’s report back to stage one with the original task. Set a total of 2–999 cycles (default 3), or clear the limit to repeat until stopped. Without Auto you approve each handoff, including the next cycle. **Stop loop** finishes the current cycle without repeating. Each cycle opens fresh terminals and can incur further charges. Archiving stops future launches, not running agents.

## Pipelines

A pipeline connects **two or more flows** in order. Each node is a workflow, not a single agent. For example, the **Image → Model → Rig** starter runs four agents in two workflows:

```mermaid
flowchart LR
    subgraph model["Game asset · Image to GLB"]
        plan["Planner · Codex"] -->|Brief| image["Designer · AGY"]
        image -->|Reference image| build["Developer · Codex + Three.js"]
    end
    subgraph rig["Model to Rig"]
        bind["Rigger · Codex"]
    end
    build -->|model.glb| bind
    bind --> result["rigged.glb"]
```

1. In **Pipelines**, open the starter above or choose **+ New pipeline**. Select one host and workspace for the whole run. For the 3D starter, [install the prerequisites](#3d-model-production) first.
2. For a new pipeline, pick the first flow, then **+ Connect workflow** to add the next. Select a node to inspect its agents, edit a step, move the node or remove it.
3. **Save** the pipeline to reuse its nodes, settings and workspace. Enter a task for this run. **Preview** shows the graph without starting agents. **Check setup** checks the machine, tools and explicit input paths.
4. Choose **Start pipeline**. The pipeline’s **Auto** setting replaces the individual flows’ Auto and Loop settings. Keep **Mission Control** open for Auto; switching tabs is fine. A failed stage pauses automatic progress.

In a flow or pipeline, choose **Run inputs** next to **Save**. Add, rename, reorder or remove fields and choose **Text**, **Count** (positive whole numbers), **Number** or **Yes / No**. Choose **Apply inputs**, then **Save** or **Update** to keep the defaults. Connecting a saved flow copies its inputs into the pipeline; existing pipeline fields with the same name take precedence.

Edit values above the task for a single run. Every stage receives the named values with the prompt, so mention the field names in your step instructions. They appear in run history and in `prompt.md` for pipelines. Never enter secrets. **Run again** restores the previous values separately from the editable task. Keep any names required by custom tools, such as `Helmets`, `Armor`, `Pants` and `Boots` for the Mixamo Animator.

In **Modular Kit · Mixamo**, open **Mixamo animations → 3D Animator** and set **Reference file** to a binary Mixamo FBX exported without skin or a ZIP of motion FBXs, e.g. `animations/My Game.zip`. The animator uses each motion file’s name as its clip name and skips character meshes in the pack. Choose **Apply step**, then **Update** to save the path. Duplicate the pipeline to keep separate settings for another game.

The [Soldier example](examples/modular-kit/pipeline.js) uses `animations/Pro Rifle Pack.zip` by default. Supply your own Mixamo archive on the selected host. Copy `examples/modular-kit` to `octopus-tools/modular-kit` inside the project and run `npm install` there. Both equipment and character steps target **zero glTF errors**. From either step’s output folder, run `node ../../../octopus-tools/modular-kit/validate.mjs model.glb` to check the export with the Khronos validator. Warnings are reported separately.

### Retry a failed step

In **Workshop → Flows** or **Pipelines**, select the paused run under **Runs**. **Resume Auto** checks the current reports again; it does not rerun a failed generator. Use **Retry step** beside the failed agent to start a fresh attempt. Earlier stages and parallel teammates keep their results. A retry can incur provider charges. Auto continues after the stage succeeds.

For a failed CLI image step, choose **Change generator**. Pick a different AGY model, an image-capable Codex model, or a custom CLI that accepts `{prompt}` and writes the image to `{output}`. Review the instructions, then choose **Retry with this generator**. The change applies to this run only. Octopus checks the new image before passing it to the next step.

### Pass reports and files between steps

Every step receives the run task. The **Input** setting determines what else it gets, both inside a flow and across workflow boundaries.

| Input | Path or value | What the agent receives |
| --- | --- | --- |
| **Previous** | None | Reports from the preceding stage |
| **Task only** | None | No additional input |
| **Text** | Literal text | The fixed text you entered |
| **Image**, **GLB**, **Code** or **File** | **Leave the path blank** | The matching output from the immediately preceding stage on the same machine, plus its reports |
| Same file types | A project-relative path, e.g. `assets/hero.glb` | An existing file in the workspace, plus the preceding reports |

When you connect a flow, Octopus clears the first step’s file path so it can use the preceding node’s output. **Later steps keep their own paths.** If you insert an accessory step before the Rigger, have it output a GLB such as `accessories.glb`, then set the Rigger’s input to **GLB** with a **blank path**. Typing `model.glb` would ask for an existing file at the workspace root instead.

A blank path needs exactly one matching output. Use a filename without folders for the output. Managed agents need read access for file inputs and write or shell access for file outputs.

### Update a linked flow

**Flows → Update** refreshes matching nodes in linked pipelines on the same host. It does not change running jobs. Editing an agent inside a pipeline changes only that node, not the source flow.

If you customized a node or a new connection would be invalid, the saved pipeline keeps its existing settings. When the counts differ, the card shows both agent counts. To replace local edits, select the node, choose **Reload saved**, review the connections and **Update** the pipeline.

### 3D model production

On the selected host, install and sign in to `agy` and `codex`. Codex must offer `gpt-6.3-astra` with image input. Prepare a dedicated folder under the configured project root, for example `mkdir model-studio && cd model-studio && npm install --ignore-scripts --save-exact three@0.187.0`. Use Node.js 22+ for this workflow.

Select the host, then **Starter flows → Game asset · Image to GLB**. This is a regular **Staged flow** with Auto on. Set the workspace and choose **Check setup** to check the CLIs and Three.js without generating anything. Edit the steps and choose **Save**. Reopen it under **Saved flows** to **Update** it, or change its name and **Duplicate** it. The model brief is per run, not part of the template.

The original **+ 3D model flow** still works. Choose **Edit as staged flow** there to copy its instructions, workspace and current brief into an independent staged draft. Saving it does not change the original or any running job.

Enter the object description and choose **Start first stage**. Keep Mission Control open for Auto. A read-only Codex planner writes the specification. AGY uses its built-in image generator and must return a new conversation artifact; its CLI does not expose a separate Nano Banana version selector. Codex receives the image itself, builds `model.mjs`, and runs `node export.mjs` inside its workspace-write sandbox. Octopus checks the exported `model.glb` for embedded geometry before reporting success. Collect the last report for the output paths. The flow stops on a missing reference or failed export. Review generated code before running it outside the sandbox.

### Prompt to Rig

For a rigged model from text alone, choose **Flows → Starter flows → Prompt to Rig**. Select a workspace with Three.js installed, describe the asset and its moving parts, and click **Check setup** then **Start first stage**. This flow uses Codex directly, without AGY, a reference image or an existing `model.glb`. For procedural canvas textures under Node, install `@napi-rs/canvas` in the workspace too.

With Auto on, the Developer exports a static `model.glb` and the Rigger binds that exact file. Look for `prompt.md` in the run folder and `rigged.glb` in the Rigger’s subfolder. For a modular kit, the primary file contains one equipped set. Add an animation step separately if you want motion clips.

### Model to Rig and connected workflows

Choose **Rig this model** on a completed model run, or **Starter flows → Model to Rig** and select **Latest model** or **Change input**. Use a static, self-contained GLB in the selected workspace. Describe what should move, then start the stage. Codex inspects the rest pose and writes a joint plan (`rig.json`). Octopus binds the meshes and checks the skeleton and weights before publishing `rigged.glb` in a new job folder. The input is unchanged. Rigging adds bones and skinning, not animation clips.

### Run titles and output folders

Each pipeline saves the task you launch with in `octopus-output/<project_slug>_<run_id>/prompt.md`. This includes any edits you made after using the wand. Retries leave the original file untouched. The prompt is part of the run, not the reusable template. Keep secrets out of the task, especially if you share or sync the output folder.

**Run title** defaults to a short title from the task. Override it before starting if the task is sensitive or the title is too broad. The title is not part of the saved template. Workshop and Mission Control show the readable title. On disk, project and step folders use lowercase words separated by underscores, followed by their original IDs: `octopus-output/bronze_crane_<run_id>/01_animator_<job_id>/`. Repeating a title never replaces an earlier run. **Rig this model** keeps the follow-up rig inside the model’s task folder. For an older completed run, **Organize outputs** copies its files into this structure without breaking old paths.

## Connect more computers

![Octopus Fleet with three connected computers, their operating systems, memory and agent counts](fleet.png)

Register trusted SSH machines in Herdr Core first. Each remote needs macOS or Linux, Node.js 18+, Git, `hc` and at least one signed-in agent. Use the names shown by `hc machine ls`. Only machines passed with `--remote` are configured. Each host’s options follow its name; local options come first.

```sh
hc machine ls
node install.mjs --keys --root "~/Projects" --project "Game=~/Projects/game" \
  --remote studio --root "~/Projects" --project "Game=~/Projects/game" \
  --remote build --root "~/Work" --project "Game=~/Work/game"
```

If the hosts use different agents or providers, put `--agent` and `--model` in each host’s option group. Quoted `~/` paths are expanded on the target machine. `--project` adds a favorite; it neither clones nor copies a repository.

**Fleet** shows connectivity, installed agents and their versions, free RAM, running agents and the selected checkout’s Git status. Pick the project under `studio` and click **Team** to run a whole team there while you work locally. You can also open a shell or start a single session of any installed agent with a specific model. An agent below its minimum version is listed with its launch button disabled. Check the branch and revision on each host before sharing work.

### Project sync

File sync and agent placement are independent. Prefer separate Git checkouts when you need separate histories or branches. For a live shared working tree, install [Mutagen](https://mutagen.io/) on the controller and make `mutagen` available to Herdr on `PATH`, set `MUTAGEN_PATH`, or pass `--mutagen` with the absolute executable path at install time. Use direct, noninteractive OpenSSH connections with verified host keys, `ssh` and `scp`; custom `hc --via` transports are not supported for sync.

1. On one machine select a non-hidden Git working-tree root directly inside its configured `--root`. Do not use a symlink. Make sure all configured roots exist.
2. Open **Project sync** and review the machines and files before confirming. This creates **new** folders under `Herdr-Sync` on the other configured machines. Existing clones are never reused. Each copy starts with an empty Git history.
3. **Refresh** and choose **Use paths** once every link is ready. Changes **and deletions** propagate in both directions. Resolve conflicts manually. **Stop** ends the sync group but keeps the files. Stop groups before changing SSH registrations or uninstalling. A failed start can leave reserved folders behind.

Sync excludes Git metadata, hidden files, symlinks, common build outputs and several credential patterns. See the [actual exclusions](runtime/sync.mjs). This is **not** a secret scanner or backup. Review untracked files and keep private material outside the project. Closing a flow or Herdr does not stop sync.

### Optional automations

Add `--automations` to install three **disabled** Herdr Workspaces examples: weekday planning when Git changes, a test plan after the daily plan, and review when a task enters review. Open **Automations**, inspect the trigger, project and permissions, then enable only those you want.

## Data, updates and removal

Octopus runs local programs and can run programs on selected remote hosts through `hc`. Tool restrictions are not an OS sandbox. The read-only Git tool ignores hooks, filters and lazy fetches configured by the repository or its submodules, and stays inside the project folder; your own global filters, such as Git LFS, keep working. Some of these protections need Git 2.38 or newer. Read the role instructions and enable only trusted skills and tools. Prompts, outputs and project data may reach your chosen provider. Never put secrets in saved instructions or handoffs.

- Desktop mods: `octopus`, `octopus-fleet` and `octopus-overview` under `~/.config/herdr-app/mods/` (or `HERDR_APP_HOME/mods/`). Herdr stores profiles, paths, recipes, tasks and recent runs in its shared state under `octopus.*`.
- Per host: `~/.herdr/octopus/` contains the generated configuration, agent adapters, OMP extensions, per-launch session files, reports and the install manifest. Each report keeps up to 5,000 characters of the final response; use the terminal for longer output. Herdr Core templates are `octopus-*.md` under its configured templates folder. The optional automation files go in `~/.herdr/automations/` on the controller.
- **Update:** pull the repository and repeat your original install command with the same host order, project roots, favorites and options. Append new hosts at the end. Replaced managed files are backed up under `~/.herdr/octopus/backup-*`. The installer refuses to overwrite unrelated files. If a run stops partway, the error names the machines that were already updated; running the same command again is safe.
- **Remove:** stop sync, disable automations and close any Octopus agents you no longer need. Review `.install-manifest.json` under the runtime folder on each machine. Remove only the listed Octopus files and optional bindings you added. Preserve any reports or backups you want, then remove the runtime folder. Do not delete Herdr’s shared state or your projects.

## Troubleshooting and verification

- **`Expected a regular glb artifact` before launch:** the step points to a file that is not a regular file at the specified path. For a generated model, select **GLB**, clear the path, then **Apply step → Update**. For a standalone rig, select an existing model with **Change input**. See [file handoffs](#pass-reports-and-files-between-steps).
- **A pipeline shows the old agent count:** check the source flow’s saved count, not just its draft. Click **Update** in Flows, then [review the linked node](#update-a-linked-flow).
- **Auto is waiting:** keep Mission Control open. Check each agent in the current stage for a pending approval, an interim report or an error. Auto waits for all final reports.

- **The manager only writes a plan:** use **Agents**, not a Manager step in a staged flow. Check that the manager’s card shows **Dispatch**, that the team includes a peer and that the manager has the `team` tool. After changing profiles, choose **+ New team** to load them.
- **An existing team still shows an old tool error:** agents load their tools at startup. Start a new team after upgrading, or restart the affected sessions. Before resending a task, check the recipient’s status and terminal to avoid duplicate work.
- **No model or missing skill:** check that agent’s sign-in on the target; for OMP, also run `omp models --json --no-extensions` there. Refresh the picker or reselect the skill there. Skills are resolved on that host, not transferred.
- **An agent is missing from the picker:** it was not found on that computer at install time, or it is older than its minimum version (the installer prints a warning). Install or update it, sign in, and run the installer again with the same options.
- **Missing report:** open the step’s terminal and check for an approval, cancellation or error. Only a completed response becomes a handoff. A Claude Code step that ended its turn while background work was still running hands off an interim report, marked as such; collect again after that work has finished to get the final text.
- **Missing panel or template:** run `hc templates --json` and `herdr-app check` on each installed mod folder. Check `herdr-app status` for loading errors. Verify that the installer and the running app use the same home directories.
- **Development:** `node --test test/*.test.mjs` exercises the agent adapters, the installer’s plan, routing, roster changes, launch permissions, exact model selection, handoffs and sync readiness using temporary host settings. It does not contact a model or a remote.

See [RECIPE.md](RECIPE.md) for the native panel design and behavior.
