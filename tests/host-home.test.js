// The Harness home the host side reads and writes: the host's own resolver
// when it provides one, otherwise the same rules as Harness.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { dshHome } from '../src/host-util.js';

const previous = process.env.DSH_HOME;
afterEach(() => {
	if (previous === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previous;
});

const hostWith = (homePath) => ({ reflect: { get: (name) => (name === 'dshHomePath' ? homePath : undefined) } });

test('the host resolver wins over $DSH_HOME', () => {
	process.env.DSH_HOME = '/tmp/env-home';
	const host = resolve('/srv/dsh-home');
	expect(dshHome(hostWith((...segments) => join(host, ...segments)))).toBe(host);
	// Older hosts expose services through ctx.get only.
	expect(dshHome({ get: (name) => (name === 'dshHomePath' ? () => host : undefined) })).toBe(host);
});

test('a missing, broken or relative host answer falls back to the local rules', () => {
	process.env.DSH_HOME = '/tmp/env-home';
	const local = resolve('/tmp/env-home');
	expect(dshHome()).toBe(local);
	expect(dshHome({})).toBe(local);
	expect(dshHome(hostWith('not a function'))).toBe(local);
	expect(dshHome(hostWith(() => 'relative/home'))).toBe(local);
	expect(dshHome(hostWith(() => { throw new Error('boom'); }))).toBe(local);
	expect(dshHome({ reflect: { get: () => { throw new Error('not provided'); } } })).toBe(local);
});

test('without the host resolver, $DSH_HOME follows the Harness rules', () => {
	const cases = [undefined, '', '   ', '~', '~/dsh-alt', 'relative/dsh', '/tmp/dsh-abs'];
	for (const value of cases) {
		if (value === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = value;
		expect([value, dshHome()]).toEqual([value, resolveDshHome()]);
	}
	process.env.DSH_HOME = '~/dsh-alt';
	expect(dshHome()).toBe(join(homedir(), 'dsh-alt'));
	process.env.DSH_HOME = '  ';
	expect(dshHome()).toBe(join(homedir(), '.dsh'));
});
