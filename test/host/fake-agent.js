// Stand-in for a review agent: for every [decompr thread=...] message typed
// into its terminal, it appends an answer to the review file. Everything typed
// is also kept in <file>.inbox, so a test can see what the agent was sent.
// Usage: node fake-agent.js <path to agent.jsonl>
const fs = require('node:fs');
const readline = require('node:readline');

const file = process.argv[2];
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  fs.appendFileSync(file + '.inbox', line + '\n');
  // A follow-up includes the earlier echo in its history. Only the leading tag is a request.
  const m = /^\[decompr thread=(\S+)(.*)\]/.exec(line);
  if (!m) return;
  fs.appendFileSync(file, JSON.stringify({ replyTo: m[1], body: `echo: ${m[0]}` }) + '\n');
});
console.log('fake agent ready');
if (process.argv[3] === '--report') process.stdout.write('\x1b]7501;state=idle:app=fake\x1b\\');
