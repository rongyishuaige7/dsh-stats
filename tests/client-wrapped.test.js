import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { zh, en } = require('../src/client-locale.cjs');
const { createOpenStore } = require('../src/client-data.cjs');
const { projectDurations } = require('../src/client-timeline-model.cjs');
const {
	wrappedWindowState,
	summarizeWrappedYear,
	buildWrappedPrompt,
	findComposerElement,
	writeComposerElement,
	clearWrappedToast,
	launchWrappedInChat
} = require('../src/client-wrapped.cjs');
const { WrappedBubble, ExportMenu } = require('../src/client-header.cjs');
const clientMod = require('../src/client.cjs');
const { StatsPanel } = clientMod.__test;

const SLOT_MS = 1800000;

function slotAt(iso) {
	return Math.floor(Date.parse(iso) / SLOT_MS);
}

function makeFakeStorage() {
	const store = new Map();
	return {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => { store.set(k, String(v)); },
		removeItem: (k) => { store.delete(k); },
		clear: () => { store.clear(); }
	};
}

function mountComponent(Component, initialProps) {
	const states = [];
	const refs = [];
	const memos = [];
	const callbacks = [];
	const effects = [];
	let stateIdx = 0;
	let refIdx = 0;
	let memoIdx = 0;
	let cbIdx = 0;
	let effectIdx = 0;
	let currentProps = initialProps;
	let lastTree = null;
	let dirty = false;

	const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
	const dispatcherHolder = internals?.ReactCurrentDispatcher || internals?.H;

	const depsChanged = (prev, next) => {
		if (!prev || !next || prev.length !== next.length) return true;
		for (let i = 0; i < next.length; i++) if (!Object.is(prev[i], next[i])) return true;
		return false;
	};

	const subscriptions = [];
	const flushRender = () => {
		dirty = false;
		stateIdx = 0;
		refIdx = 0;
		memoIdx = 0;
		cbIdx = 0;
		effectIdx = 0;
		const pendingEffects = [];

		const dispatcher = {
			useState(init) {
				const idx = stateIdx++;
				if (idx >= states.length) states.push(typeof init === 'function' ? init() : init);
				const setState = (next) => {
					const prev = states[idx];
					const resolved = typeof next === 'function' ? next(prev) : next;
					if (!Object.is(prev, resolved)) {
						states[idx] = resolved;
						if (!dirty) {
							dirty = true;
							queueMicrotask(() => { if (dirty) flushRender(); });
						}
					}
				};
				return [states[idx], setState];
			},
			useRef(init) {
				const idx = refIdx++;
				if (idx >= refs.length) refs.push({ current: init });
				return refs[idx];
			},
			useMemo(fn, deps) {
				const idx = memoIdx++;
				if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
					memos[idx] = { value: fn(), deps };
				}
				return memos[idx].value;
			},
			useCallback(fn, deps) {
				const idx = cbIdx++;
				if (idx >= callbacks.length || depsChanged(callbacks[idx].deps, deps)) {
					callbacks[idx] = { value: fn, deps };
				}
				return callbacks[idx].value;
			},
			useEffect(fn, deps) {
				const idx = effectIdx++;
				if (idx >= effects.length) {
					effects.push({ deps, cleanup: null });
					pendingEffects.push({ idx, fn });
				} else if (deps === undefined || depsChanged(effects[idx].deps, deps)) {
					effects[idx].deps = deps;
					pendingEffects.push({ idx, fn });
				}
			},
			useLayoutEffect(fn, deps) { return dispatcher.useEffect(fn, deps); },
			useContext() { return null; },
			useSyncExternalStore(subscribe, getSnapshot) {
				if (!subscriptions.includes(subscribe)) {
					subscriptions.push(subscribe);
					subscribe(() => {
						if (!dirty) {
							dirty = true;
							queueMicrotask(() => { if (dirty) flushRender(); });
						}
					});
				}
				return getSnapshot();
			},
		};

		const prevDispatcher = dispatcherHolder.current;
		dispatcherHolder.current = dispatcher;
		try {
			lastTree = Component(currentProps);
		} finally {
			dispatcherHolder.current = prevDispatcher;
		}

		for (const item of pendingEffects) {
			if (typeof effects[item.idx].cleanup === 'function') {
				try { effects[item.idx].cleanup(); } catch {}
			}
			const cleanup = item.fn();
			effects[item.idx].cleanup = typeof cleanup === 'function' ? cleanup : null;
		}
	};

	const flush = async (ticks = 6) => {
		for (let i = 0; i < ticks; i++) {
			if (dirty) flushRender();
			await new Promise((r) => setTimeout(r, 0));
			if (dirty) flushRender();
		}
	};

	flushRender();
	return {
		tree: () => lastTree,
		flush,
		unmount: () => {
			dirty = false;
			for (const eff of effects) {
				if (typeof eff?.cleanup === 'function') try { eff.cleanup(); } catch {}
			}
		},
	};
}

function findInTree(node, predicate) {
	if (!node || typeof node !== 'object') return null;
	if (Array.isArray(node)) {
		for (const child of node) {
			const hit = findInTree(child, predicate);
			if (hit) return hit;
		}
		return null;
	}
	if (predicate(node)) return node;
	if (node.props && node.props.children) return findInTree(node.props.children, predicate);
	return null;
}

function makeFakeComposerDoc(withTextarea = true) {
	const nodes = [];
	const bodyChildren = [];
	const events = [];

	class FakeEvent {
		constructor(type, opts) {
			this.type = type;
			this.bubbles = Boolean(opts?.bubbles);
		}
	}

	class FakeTextArea {
		constructor() {
			this.tagName = 'TEXTAREA';
			this._value = '';
			this.isConnected = true;
			this.hidden = false;
			this.className = 'chat-composer-input';
			this.focused = false;
			this.selection = null;
			this.trackerValues = [];
			this._valueTracker = { setValue: (v) => this.trackerValues.push(v) };
		}
		get value() { return this._value; }
		set value(v) { this._value = String(v); }
		getAttribute(name) {
			if (name === 'placeholder') return '输入你的问题';
			if (name === 'data-testid') return 'composer-input';
			return null;
		}
		closest(sel) {
			if (sel === '.dss-overlay') return null;
			if (sel.includes('composer')) return {};
			return null;
		}
		getBoundingClientRect() { return { width: 620, height: 84, top: 520 }; }
		dispatchEvent(ev) { events.push(ev.type); return true; }
		focus() { this.focused = true; }
		setSelectionRange(a, b) { this.selection = [a, b]; }
	}

	const textarea = withTextarea ? new FakeTextArea() : null;
	if (textarea) nodes.push(textarea);

	const overlayTextarea = new FakeTextArea();
	overlayTextarea.closest = (sel) => (sel === '.dss-overlay' ? {} : null);
	nodes.push(overlayTextarea);

	const doc = {
		body: {
			appendChild(el) {
				el.isConnected = true;
				bodyChildren.push(el);
				return el;
			}
		},
		createElement(tag) {
			const classes = new Set();
			const attrs = new Map();
			const el = {
				tagName: tag.toUpperCase(),
				id: '',
				className: '',
				textContent: '',
				isConnected: false,
				classList: {
					add: (c) => classes.add(c),
					remove: (c) => classes.delete(c),
					contains: (c) => classes.has(c)
				},
				setAttribute: (k, v) => attrs.set(k, v),
				getAttribute: (k) => attrs.get(k) || null,
				remove() {
					this.isConnected = false;
					const idx = bodyChildren.indexOf(this);
					if (idx >= 0) bodyChildren.splice(idx, 1);
				}
			};
			return el;
		},
		getElementById(id) {
			return bodyChildren.find((c) => c.id === id) || null;
		},
		querySelectorAll() {
			return nodes;
		}
	};

	const win = {
		Event: FakeEvent,
		HTMLTextAreaElement: FakeTextArea,
		getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
	};

	return { doc, win, textarea, overlayTextarea, events, bodyChildren };
}

describe('wrappedWindowState (UTC+8 seasonal window)', () => {
	test('opens Dec 15 and closes after Jan 25 Beijing time, rolling year cleanly', () => {
		expect(wrappedWindowState(Date.parse('2026-12-14T23:59:59+08:00'))).toEqual({ inWindow: false, year: 2026 });
		expect(wrappedWindowState(Date.parse('2026-12-15T00:00:00+08:00'))).toEqual({ inWindow: true, year: 2026 });
		expect(wrappedWindowState(Date.parse('2026-12-26T12:00:00+08:00'))).toEqual({ inWindow: true, year: 2026 });
		expect(wrappedWindowState(Date.parse('2027-01-01T00:00:00+08:00'))).toEqual({ inWindow: true, year: 2026 });
		expect(wrappedWindowState(Date.parse('2027-01-25T23:59:59+08:00'))).toEqual({ inWindow: true, year: 2026 });
		expect(wrappedWindowState(Date.parse('2027-01-26T00:00:00+08:00'))).toEqual({ inWindow: false, year: 2026 });
		expect(wrappedWindowState(Date.parse('2027-06-30T12:00:00+08:00'))).toEqual({ inWindow: false, year: 2026 });
		expect(wrappedWindowState(Date.parse('2027-07-01T12:00:00+08:00'))).toEqual({ inWindow: false, year: 2027 });
		expect(wrappedWindowState(Date.parse('2027-12-15T00:00:00+08:00'))).toEqual({ inWindow: true, year: 2027 });
	});
});

describe('summarizeWrappedYear & buildWrappedPrompt', () => {
	const projects = [
		{
			id: 'p1',
			name: 'dsh-stats',
			sessions: [
				{
					id: 's1',
					subagent: false,
					slotUsage: [
						{
							slot: slotAt('2026-12-24T10:00:00+08:00'),
							uncached: 20000,
							cacheRead: 180000,
							output: 10000,
							cacheWrite: 0,
							modelCanonical: 'deepseek-v4',
							cost: { currency: 'CNY', amount: 12.5, pricing: { cacheSavingAmount: 30 } }
						},
						{
							slot: slotAt('2026-12-25T10:00:00+08:00'),
							uncached: 10000,
							cacheRead: 90000,
							output: 5000,
							cacheWrite: 0,
							modelCanonical: 'deepseek-v4',
							cost: { currency: 'CNY', amount: 6.5, pricing: { cacheSavingAmount: 15 } }
						},
						// 2026-12-31 16:00 UTC is 2027-01-01 00:00 UTC+8 -> must NOT count toward 2026
						{
							slot: slotAt('2027-01-01T00:00:00+08:00'),
							uncached: 999999,
							cacheRead: 0,
							output: 0,
							cacheWrite: 0,
							modelCanonical: 'other-model',
							cost: { currency: 'CNY', amount: 99 }
						}
					],
					slots: [
						{ slot: slotAt('2026-12-24T10:00:00+08:00'), ms: 1800000 },
						{ slot: slotAt('2026-12-25T10:00:00+08:00'), ms: 1800000 }
					],
					slotStats: [
						{ slot: slotAt('2026-12-24T10:00:00+08:00'), llmMs: 1800000, toolMs: 600000 }
					]
				},
				{
					id: 's2',
					subagent: true,
					slotUsage: [
						{
							slot: slotAt('2026-12-25T11:00:00+08:00'),
							uncached: 0,
							cacheRead: 50000,
							output: 2000,
							cacheWrite: 0,
							modelCanonical: 'claude-sonnet-4',
							cost: { currency: 'CNY', amount: 3 }
						}
					],
					slots: []
				}
			]
		}
	];

	const dayRow = (date, projectId, ms) => ({ date, dayTotalMs: ms, slotBlocks: [{ slot: 20, projectId, name: projectId, colorIndex: 0, ms }] });
	const days = [dayRow('2026-12-24', 'p1', 1800000), dayRow('2026-12-25', 'p1', 1800000), dayRow('2027-01-01', 'p1', 1800000)];

	test('adds up the year in Beijing time and leaves out the next-year boundary slot', () => {
		expect(summarizeWrappedYear(projects, 2026, { days })).toEqual({
			year: 2026, hasData: true, costCny: 22, cacheSavedCny: 45, devHours: 1, hiddenCount: 0
		});
		expect(summarizeWrappedYear(projects, 2027, { days })).toMatchObject({ hasData: true, costCny: 99, cacheSavedCny: 0, devHours: 0.5 });
		expect(summarizeWrappedYear(projects, 2025, { days }).hasData).toBe(false);
	});

	test('falls back to the session total when a session has no slots', () => {
		const old = (updatedAt) => [{ id: 'p1', sessions: [{ id: 'a', updatedAt: Date.parse(updatedAt), cost: { status: 'estimated', totals: [{ currency: 'CNY', amount: 7 }] } }] }];
		expect(summarizeWrappedYear(old('2026-05-01T10:00:00+08:00'), 2026)).toMatchObject({ hasData: true, costCny: 7 });
		expect(summarizeWrappedYear(old('2027-01-01T00:00:00+08:00'), 2026)).toMatchObject({ hasData: false, costCny: 0 });
	});

	test('takes development time from the merged timeline, so parallel sessions count once', () => {
		const slot = slotAt('2026-12-24T10:00:00+08:00');
		const session = (id, subagent) => ({ id, subagent, slotUsage: [{ slot, uncached: 10, cacheRead: 0, cacheWrite: 0, output: 1 }], slots: [{ slot, ms: 1800000 }] });
		const parallel = [{ id: 'p1', name: 'one', sessions: [session('a', false), session('b', true), session('c', true)] }];
		const timeline = [dayRow('2026-12-24', 'p1', 1800000)];
		const summary = summarizeWrappedYear(parallel, 2026, { days: timeline });
		expect(summary.devHours).toBe(0.5);
		expect(summary.devHours).toBe([...projectDurations(timeline).values()].reduce((a, b) => a + b, 0) / 3600000);
	});

	test('leaves hidden projects out of every number and out of the prompt', () => {
		const secret = {
			id: 'p2', name: 'secret-client',
			sessions: [{ id: 'x', slotUsage: [{ slot: slotAt('2026-12-20T10:00:00+08:00'), uncached: 5000000, cacheRead: 0, cacheWrite: 0, output: 0, modelCanonical: 'secret-model', cost: { currency: 'CNY', amount: 500 } }] }]
		};
		const withSecret = [...days, dayRow('2026-12-20', 'p2', 1800000)];
		const base = summarizeWrappedYear(projects, 2026, { days });
		const summary = summarizeWrappedYear([...projects, secret], 2026, { days: withSecret, hidden: { p2: true, p1: false } });
		expect(summary).toEqual({ ...base, hiddenCount: 1 });
		for (const isEn of [false, true]) {
			const prompt = buildWrappedPrompt(summary, isEn);
			expect(prompt).not.toMatch(/secret/);
			expect(prompt).toContain(isEn ? 'DSH Usage also hides 1 project(s)' : 'DSH 用量里还隐藏了 1 个项目');
			expect(prompt).toContain('--drop-excluded-totals');
			expect(buildWrappedPrompt(base, isEn)).not.toMatch(/also hides|还隐藏了|--drop-excluded-totals/);
		}
		expect(summarizeWrappedYear([secret], 2026, { days: withSecret, hidden: { p2: true } }).hasData).toBe(false);
	});

	test('hands the work to the report tool in three steps, for the report year in Beijing time', () => {
		for (const isEn of [false, true]) {
			const prompt = buildWrappedPrompt({ year: 2027 }, isEn);
			const lines = prompt.split('\n');
			expect(lines).toHaveLength(4);
			expect(lines[0]).toContain('2027');
			expect(lines[1]).toContain('`npx -y @rongyi7/agent-report-2026@latest scan --year 2027 --tz Asia/Shanghai`');
			expect(lines[2]).toContain('`npx --offline @rongyi7/agent-report-2026 collect --year 2027 --tz Asia/Shanghai [--auto-safe]');
			expect(lines[3]).toContain('`npx --offline @rongyi7/agent-report-2026 render --insights-stdin`');
			expect(lines[3]).toContain(isEn ? 'use `2027` for whole-year totals' : '全年累计写「2027 年度」');
			expect(prompt).not.toContain('2026 年');
			expect(prompt).toContain('npm_config_cache="$PWD/agent-report-2026-output/.npm-cache"');
			expect(prompt).not.toMatch(/undefined|null|NaN|~\/\.dsh/);
		}
	});

	test('adds only the DSH figures the tool cannot work out, and names no project or model', () => {
		const summary = summarizeWrappedYear(projects, 2026, { days });
		const zhPrompt = buildWrappedPrompt(summary, false);
		expect(zhPrompt).toContain('只含 DSH');
		expect(zhPrompt).toContain('：估算费用约¥22，缓存省下约¥45，开发时长1小时。');
		expect(zhPrompt).toContain('我选择隐藏费用时不写金额');
		const enPrompt = buildWrappedPrompt(summary, true);
		expect(enPrompt).toContain('DSH only');
		expect(enPrompt).toContain(': estimated spend about ¥22, cache savings about ¥45, development time 1 hours. ');
		expect(enPrompt).toContain('Leave amounts out if I choose to hide cost');
		expect(zhPrompt + enPrompt).not.toMatch(/dsh-stats|deepseek-v4|claude-sonnet-4|367/);
	});

	test('leaves out figures that are missing or round to nothing', () => {
		const zhPrompt = buildWrappedPrompt({ year: 2026, costCny: 0.3, cacheSavedCny: 0, devHours: 2.5 }, false);
		expect(zhPrompt).toContain('：开发时长2.5小时。');
		expect(zhPrompt).not.toMatch(/¥|估算费用|缓存省下/);
		for (const isEn of [false, true]) {
			expect(buildWrappedPrompt({ year: 2026, costCny: 0, cacheSavedCny: 0, devHours: 0 }, isEn)).not.toMatch(/补充数据|Extra figures/);
		}
	});
});

describe('launchWrappedInChat composer fill & fallback', () => {
	test('closes panel, starts blank session, fills composer (skipping overlay), copies and shows toast', async () => {
		const { doc, win, textarea, overlayTextarea, events } = makeFakeComposerDoc(true);
		let closed = 0;
		let started = 0;
		let copiedText = '';

		expect(findComposerElement(doc, win)).toBe(textarea);
		const res = await launchWrappedInChat({
			prompt: 'Generate 2026 Wrapped',
			year: 2026,
			workspaces: { startSession: () => { started++; } },
			onClose: () => { closed++; },
			copyText: async (txt) => { copiedText = txt; return true; },
			t: (k) => zh[k] || k,
			doc,
			win,
			maxAttempts: 3,
			retryDelayMs: 5
		});

		expect(closed).toBe(1);
		expect(started).toBe(1);
		expect(copiedText).toBe('Generate 2026 Wrapped');
		expect(textarea.value).toBe('Generate 2026 Wrapped');
		expect(overlayTextarea.value).toBe('');
		expect(textarea.focused).toBe(true);
		expect(events).toEqual(['input', 'change']);
		expect(res).toEqual({ filled: true, copied: true });

		const toast = doc.getElementById('dss-wrapped-toast');
		expect(toast).toBeTruthy();
		expect(toast.textContent).toContain('2026');
		clearWrappedToast(doc);
		expect(doc.getElementById('dss-wrapped-toast')).toBeNull();
	});

	test('falls back to clipboard toast when no composer element is present', async () => {
		const { doc, win } = makeFakeComposerDoc(false);
		let copied = '';
		const res = await launchWrappedInChat({
			prompt: 'Fallback prompt',
			year: 2026,
			copyText: async (txt) => { copied = txt; return true; },
			t: (k) => en[k] || k,
			doc,
			win,
			maxAttempts: 2,
			retryDelayMs: 5
		});

		expect(copied).toBe('Fallback prompt');
		expect(res).toEqual({ filled: false, copied: true });
		const toast = doc.getElementById('dss-wrapped-toast');
		expect(toast.textContent).toContain('copied');
		clearWrappedToast(doc);
	});

	test('never replaces an unsent draft and hands the prompt over by clipboard instead', async () => {
		const { doc, win, textarea, events } = makeFakeComposerDoc(true);
		textarea.value = 'my unsent draft';
		const res = await launchWrappedInChat({
			prompt: 'Generate 2026 Wrapped', year: 2026, copyText: async () => true,
			t: (k) => zh[k] || k, doc, win, maxAttempts: 3, retryDelayMs: 5
		});
		expect(textarea.value).toBe('my unsent draft');
		expect(events).toEqual([]);
		expect(res).toEqual({ filled: false, copied: true });
		expect(doc.getElementById('dss-wrapped-toast').textContent).toBe(zh['wrapped.toastCopied'].replace('%d', '2026'));
		clearWrappedToast(doc);
	});

	test('waits for the new session to clear the composer before filling it', async () => {
		const { doc, win, textarea } = makeFakeComposerDoc(true);
		textarea.value = 'draft of the previous session';
		const res = await launchWrappedInChat({
			prompt: 'Generate 2026 Wrapped', year: 2026, copyText: async () => true,
			workspaces: { startSession: () => { setTimeout(() => { textarea.value = ''; }, 20); } },
			t: (k) => zh[k] || k, doc, win, maxAttempts: 40, retryDelayMs: 5
		});
		expect(res.filled).toBe(true);
		expect(textarea.value).toBe('Generate 2026 Wrapped');
		clearWrappedToast(doc);
	});

	// DSH's composer (Lexical): it takes a paste, renders a moment later and
	// reports its text without line breaks. Inserted text loses them for good.
	function richComposer(initial = '') {
		const { doc, win } = makeFakeComposerDoc(false);
		const pastes = [];
		const inserted = [];
		const editor = {
			tagName: 'DIV', isConnected: true, hidden: false, className: 'composer', isContentEditable: true,
			textContent: initial,
			getAttribute: (k) => (k === 'contenteditable' ? 'true' : null),
			closest: (sel) => (sel.includes('composer') ? {} : null),
			getBoundingClientRect: () => ({ width: 620, height: 84, top: 520 }),
			focus: () => {},
			dispatchEvent(ev) {
				if (ev.type !== 'paste') return true;
				const text = ev.clipboardData.getData('text/plain');
				pastes.push(text);
				setTimeout(() => { editor.textContent += text.replace(/\n/g, ''); }, 2);
				return false;
			}
		};
		const all = doc.querySelectorAll.bind(doc);
		doc.querySelectorAll = (sel) => [editor, ...all(sel)];
		doc.execCommand = (_name, _ui, text) => { inserted.push(text); return true; };
		win.DataTransfer = class {
			constructor() { this.data = {}; }
			setData(type, text) { this.data[type] = text; }
			getData(type) { return this.data[type] || ''; }
		};
		win.ClipboardEvent = class {
			constructor(type, init) { this.type = type; Object.assign(this, init); }
		};
		return { doc, win, editor, pastes, inserted };
	}
	const richPrompt = 'Generate my 2026 DSH Year in Review as a standalone HTML file:\n- Active days: 2\n- Sessions: 3';

	test('only targets the DSH composer and never fills an unrelated settings field', () => {
		const { doc, win, textarea } = makeFakeComposerDoc(true);
		const other = { ...textarea, className: 'settings-input', closest: () => null,
			getAttribute: () => null, getBoundingClientRect: () => ({ width: 700, height: 200, top: 300 }) };
		const chat = { ...other, className: '', tagName: 'DIV',
			getAttribute: k => k === 'data-composer-input' || k === 'contenteditable' ? 'true' : null };
		doc.querySelectorAll = () => [other];
		expect(findComposerElement(doc, win)).toBeNull();
		doc.querySelectorAll = () => [other, textarea, chat];
		expect(findComposerElement(doc, win)).toBe(chat);
		doc.querySelectorAll = () => [chat, { ...chat }];
		expect(findComposerElement(doc, win)).toBeNull();
	});

	test('an acknowledged paste is sent once even if the rich editor stays empty for several polls', async () => {
		const { doc, win, editor, pastes } = richComposer();
		editor.dispatchEvent = ev => {
			pastes.push(ev.clipboardData.getData('text/plain'));
			return false;
		};
		const result = await launchWrappedInChat({ prompt: richPrompt, doc, win, maxAttempts: 4, retryDelayMs: 1, copyText: async () => true });
		expect(pastes).toEqual([richPrompt]);
		expect(result).toEqual({ filled: false, copied: true });
		clearWrappedToast(doc);
	});

	test('a partial match, non-text draft or failed session switch never counts as a successful fill', async () => {
		for (const mode of ['prefix', 'chip', 'failed', 'rejected']) {
			const { doc, win, editor, pastes } = richComposer(mode === 'prefix' ? richPrompt.slice(0, 65) : '');
			if (mode === 'chip') editor.querySelector = () => ({});
			const workspaces = { startSession() {
				if (mode === 'failed') throw new Error('unavailable');
				if (mode === 'rejected') return Promise.reject(new Error('unavailable'));
			} };
			const result = await launchWrappedInChat({ prompt: richPrompt, doc, win, workspaces, maxAttempts: 3, retryDelayMs: 3, copyText: async () => true });
			expect(result, mode).toEqual({ filled: false, copied: true });
			expect(pastes).toEqual([]);
			clearWrappedToast(doc);
		}
	});

	test('pastes into a rich editor once, keeps the line breaks and reports it as filled', async () => {
		for (const copied of [true, false]) {
			const { doc, win, editor, pastes, inserted } = richComposer();
			const res = await launchWrappedInChat({
				prompt: richPrompt, year: 2026, copyText: async () => copied,
				t: (k) => zh[k] || k, doc, win, maxAttempts: 5, retryDelayMs: 10
			});
			expect(res).toEqual({ filled: true, copied });
			expect(pastes).toEqual([richPrompt]);
			expect(inserted).toEqual([]);
			expect(editor.textContent).toBe(richPrompt.replace(/\n/g, ''));
			expect(doc.getElementById('dss-wrapped-toast').textContent).toBe(zh['wrapped.toastFilled'].replace('%d', '2026'));
			clearWrappedToast(doc);
		}
	});

	test('keeps a draft in a rich editor, and a prompt from an earlier click with the edits made to it', async () => {
		const edited = richPrompt.replace(/\n/g, '') + ' Use a dark theme.';
		for (const [initial, filled] of [['my unsent draft', false], [edited, true]]) {
			const { doc, win, editor, pastes, inserted } = richComposer(initial);
			const res = await launchWrappedInChat({
				prompt: richPrompt, year: 2026, copyText: async () => true,
				t: (k) => zh[k] || k, doc, win, maxAttempts: 3, retryDelayMs: 5
			});
			expect(res).toEqual({ filled, copied: true });
			expect([pastes, inserted]).toEqual([[], []]);
			expect(editor.textContent).toBe(initial);
			clearWrappedToast(doc);
		}
	});

	test('does not claim the prompt was copied when the clipboard write failed', async () => {
		for (const copyText of [async () => false, async () => { throw new Error('denied'); }]) {
			for (const dict of [zh, en]) {
				const { doc, win } = makeFakeComposerDoc(false);
				const res = await launchWrappedInChat({ prompt: 'p', year: 2026, copyText, t: (k) => dict[k] || k, doc, win, maxAttempts: 1, retryDelayMs: 1 });
				expect(res).toEqual({ filled: false, copied: false });
				expect(dict['wrapped.toastFailed']).toBeTruthy();
				expect(doc.getElementById('dss-wrapped-toast').textContent).toBe(dict['wrapped.toastFailed'].replace('%d', '2026'));
				clearWrappedToast(doc);
			}
		}
	});

	test('writeComposerElement supports contenteditable fallback', () => {
		let dispatched = false;
		const ce = {
			tagName: 'DIV',
			isContentEditable: true,
			textContent: '',
			getAttribute: (k) => (k === 'contenteditable' ? 'true' : null),
			focus: () => {},
			dispatchEvent: () => { dispatched = true; return true; }
		};
		const ok = writeComposerElement(ce, 'hello wrapped world!', {}, { Event: class { constructor(t) { this.type = t; } } });
		expect(ok).toBe(true);
		expect(ce.textContent).toBe('hello wrapped world!');
		expect(dispatched).toBe(true);
	});
});

describe('StatsPanel WrappedBubble window, dismissal & ExportMenu stowing', () => {
	const originalStorage = globalThis.localStorage;
	afterEach(() => {
		if (originalStorage === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = originalStorage;
	});

	function sampleAggregate() {
		const stats = { uncached: 1000, cacheRead: 9000, output: 500, cacheWrite: 0, reasoning: 0, turns: 1, steps: 1, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 };
		return {
			projects: [
				{
					id: 'p1',
					name: 'dsh-stats',
					path: '/tmp/dsh-stats',
					stats,
					sessions: [
						{
							id: 's1',
							title: 'Build wrapped',
							updatedAt: Date.parse('2026-12-26T10:00:00+08:00'),
							slotUsage: [
								{
									slot: slotAt('2026-12-26T10:00:00+08:00'),
									uncached: 1000,
									cacheRead: 9000,
									output: 500,
									cacheWrite: 0,
									modelCanonical: 'deepseek-v4',
									cost: { currency: 'CNY', amount: 1.2 }
								}
							],
							slots: [{ slot: slotAt('2026-12-26T10:00:00+08:00'), ms: 600000 }],
							stats
						}
					]
				}
			],
			timeline: { days: [] },
			hostScope: 'test-host'
		};
	}

	async function mountPanelAt(isoNow) {
		const openStore = createOpenStore();
		openStore.open();
		const agg = sampleAggregate();
		const harness = mountComponent(StatsPanel, {
			useStatsOpen: (sel) => sel(openStore.getSnapshot()),
			useSessions: () => ({ sessions: {}, order: [] }),
			useWorkspaces: () => ({ workspaces: {} }),
			onClose: () => openStore.close(),
			onOpenSession: () => {},
			aggregate: async () => agg,
			t: (k) => zh[k] || k,
			now: () => Date.parse(isoNow)
		});
		await harness.flush(10);
		return harness;
	}

	test('shows top-bar bubble inside window, hides on dismiss while keeping ExportMenu entry', async () => {
		globalThis.localStorage = makeFakeStorage();
		const harness = await mountPanelAt('2026-12-26T12:00:00+08:00');
		try {
			const bubble = findInTree(harness.tree(), (n) => n.type === WrappedBubble);
			expect(bubble).toBeTruthy();
			expect(bubble.props.year).toBe(2026);

			const menu = findInTree(harness.tree(), (n) => n.type === ExportMenu);
			expect(menu).toBeTruthy();
			expect(menu.props.wrappedYear).toBe(2026);

			// Dismiss top-bar bubble
			bubble.props.onDismiss();
			await harness.flush(6);

			expect(findInTree(harness.tree(), (n) => n.type === WrappedBubble)).toBeNull();
			const menuAfter = findInTree(harness.tree(), (n) => n.type === ExportMenu);
			expect(menuAfter.props.wrappedYear).toBe(2026);
		} finally {
			harness.unmount();
		}
	});

	test('offers no report when every project with data is hidden', async () => {
		globalThis.localStorage = makeFakeStorage();
		globalThis.localStorage.setItem('dsh-stats.hidden', JSON.stringify({ p1: true }));
		const harness = await mountPanelAt('2026-12-26T12:00:00+08:00');
		try {
			expect(findInTree(harness.tree(), (n) => n.type === WrappedBubble)).toBeNull();
			expect(findInTree(harness.tree(), (n) => n.type === ExportMenu).props.wrappedYear).toBeNull();
		} finally {
			harness.unmount();
		}
	});

	test('auto-retires top-bar bubble after Jan 25 while keeping ExportMenu entry stowed', async () => {
		globalThis.localStorage = makeFakeStorage();
		const harness = await mountPanelAt('2027-01-26T00:05:00+08:00');
		try {
			expect(findInTree(harness.tree(), (n) => n.type === WrappedBubble)).toBeNull();
			const menu = findInTree(harness.tree(), (n) => n.type === ExportMenu);
			expect(menu).toBeTruthy();
			expect(menu.props.wrappedYear).toBe(2026);
		} finally {
			harness.unmount();
		}
	});
});
