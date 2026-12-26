// Installed in the user's Codex home by DecomPR. No extension or npm dependencies.
const fs = require('node:fs');
const path = require('node:path');

const token = process.env.DECOMPR_CODEX_BINDING;
const terminal = process.env.HC_TERMINAL_ID;
if (terminal && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)) {
  try {
    const event = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (event.hook_event_name === 'SessionStart' && event.source === 'startup' && typeof event.session_id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(event.session_id)) {
      fs.writeFileSync(path.join(__dirname, token + '.json'),
        JSON.stringify({ terminal, id: event.session_id }), { flag: 'wx', mode: 0o600 });
    }
  } catch {
    // Never block a review or send hook output to the model.
  }
}
