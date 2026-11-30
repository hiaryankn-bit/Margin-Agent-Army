#!/usr/bin/env node
// A stand-in for macOS /usr/bin/sandbox-exec used only by the test suite (sandboxing itself can't be
// exercised on Linux). Called as `fake -p <profile> <bin> <args...>`: it records the profile and the
// command it was asked to confine to $MOCK_SBX_LOG, then runs the command unconfined.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [flag, profile, bin, ...args] = process.argv.slice(2);
if (flag !== '-p' || !profile || !bin) { console.error('usage: sandbox-exec -p <profile> <command> [args...]'); process.exit(64); }
if (process.env.MOCK_SBX_LOG) fs.appendFileSync(process.env.MOCK_SBX_LOG, JSON.stringify({ profile, bin, args: args.map(a => a.slice(0, 200)), cwd: process.cwd() }) + '\n');
const r = spawnSync(bin, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
