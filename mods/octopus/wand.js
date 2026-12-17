import { exec, theme } from 'herdr';
import { agentTitle } from './agents.js';
import { button } from './ui.js';

async function rewrite(h, choice, kind, limit, text) {
  const args = [h.home + '/.herdr/octopus/wand.mjs', JSON.stringify({ ...choice, kind, limit, text })];
  if (h.platform === 'win32' && JSON.stringify([h.node, ...args]).length > 30000) {
    throw new Error('This draft is too long to send on Windows. Shorten it and try again.');
  }
  const [bin, argv] = h.on ? ['/usr/bin/env', ['PATH=' + h.path, h.node, ...args]] : [h.node, args];
  let result;
  try { result = await exec(bin, argv, { on: h.on, cwd: h.home, timeout: 85000 }); }
  catch { throw new Error(`Could not run the rewrite on ${h.title}. Check that the host is connected and Octopus is installed.`); }
  let reply;
  try { reply = JSON.parse(result.stdout); } catch { /* Older installs do not have the standalone runtime. */ }
  if (result.code || typeof reply?.text !== 'string') {
    throw new Error(reply?.error || `Could not read the rewrite on ${h.title}. Run the Octopus installer again.`);
  }
  return reply.text;
}

export class Wand {
  fields = new Map();

  // Editors may reuse the same Wand for a different draft after invalidating it.
  close() { this.fields.clear(); }

  button(id, state, kind, limit, h, choice) {
    let f = this.fields.get(id);
    if (f?.state !== state || f.kind !== kind || f.limit !== limit) {
      f = { state, kind, limit };
      this.fields.set(id, f);
    }
    const { agent, model, effort } = choice ?? {};
    const target = h && `${h.on ?? ''}\0${h.home}\0${agent}\0${model}\0${effort ?? ''}`;
    if (target !== f.target) {
      f.target = target;
      f.pending = null;
      f.feedback = null;
    }
    const current = f.undo || f.feedback ? state.value() : null;
    if (f.undo && current !== f.undo.after) f.undo = null;
    if (f.feedback && current !== f.feedback.forText) f.feedback = null;
    const ready = h?.agents?.[agent] && model;
    const label = ready ? `${h.title} · ${agentTitle(agent)} · ${model}${effort ? ' · ' + effort : ''}` : '';
    const undo = f.undo;
    const hint = f.pending ? `Rewriting with ${label}…` : undo ? 'Rewritten. Click to restore the original.' :
      f.feedback ? `${f.feedback.message} Click to try again.` : ready ?
        `Rewrite with ${label}. Sends only this field’s text, not project files. Start with a few words.` :
        'Select an installed agent and model to rewrite this field.';
    const color = f.feedback?.error ? theme().blocked : theme().accent;
    return button(id, f.pending ? '…' : undo ? '↶' : f.feedback?.error ? '!' : '✦', cx => {
      if (this.fields.get(id) !== f || f.target !== target || f.pending) return;
      if (undo) {
        // Never undo over edits typed after the button was rendered.
        if (f.undo === undo && state.value() === undo.after) state.set_value(undo.before);
        f.undo = null;
        return;
      }
      if (!ready) return;
      const before = state.value();
      if (!before.trim()) {
        f.feedback = { forText: before, error: true, message: 'Enter a few words first.' };
        return;
      }
      if (before.length > limit) {
        f.feedback = { forText: before, error: true, message: `Shorten the draft to ${limit} characters before rewriting.` };
        return;
      }
      const pending = {};
      f.pending = pending;
      f.feedback = null;
      cx.spawn(async context => {
        let after, error;
        try { after = await rewrite(h, { agent, model, effort: effort ?? '' }, kind, limit, before); }
        catch (e) { error = e.message; }
        if (this.fields.get(id) !== f || f.pending !== pending) return;
        f.pending = null;
        const now = state.value();
        if (now !== before) f.feedback = { forText: now, message: 'The field changed while rewriting. Your edits were kept.' };
        else if (error) f.feedback = { forText: before, error: true, message: error };
        else if (after === before) f.feedback = { forText: before, message: 'No changes suggested.' };
        else {
          state.set_value(after);
          f.undo = { before, after };
        }
        context.notify();
      });
    }, false, hint).w(30).px(0).text_color(color);
  }
}
