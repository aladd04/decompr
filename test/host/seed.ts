// Prepare an active review before VS Code starts, using the same layout as a real checkout.
import * as fs from 'node:fs';
import { keyFor, newState, type ReviewIdentity } from '../../src/model';
import { agentFile, prepareReviewDir, stateFile, writeCurrent, writeJson } from '../../src/store';

const [, , root, mergeBase] = process.argv;
const identity: ReviewIdentity = ['branch', 'feature', 'refs/heads/main'];
const key = keyFor(identity);
const dir = prepareReviewDir(root, key);
fs.mkdirSync(dir);
writeJson(stateFile(dir), newState({ key, identity, kind: 'branch', branch: 'feature', baseRef: 'main', mergeBase }));
fs.writeFileSync(agentFile(dir), '');
writeCurrent(root, key);
