import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { tipRows, tipProps, showTipRaw, hideTip, suppressNextFocusTip } = require('../src/client-tip.cjs');
const { useDialogFocus } = require('../src/client-dialog.cjs');
const { normalizeGlance } = require('../src/client-glance.cjs');
const { zh } = require('../src/client-locale.cjs');
const { StatsTrigger } = require('../src/client.cjs').__test;

function createDomEnv() {
	const docListeners = new Map();
	const winListeners = new Map();
	let tooltip = null;

	function makeTooltipEl() {
		const classes = new Set();
		const attrs = new Map();
		return {
			id: 'dss-tooltip',
			className: 'dss-tt',
			innerHTML: '',
			style: { left: '', top: '' },
			attrs,
			setAttribute(name, value) { attrs.set(name, String(value)); },
			getAttribute(name) { return attrs.get(name) ?? null; },
			classList: {
				add(name) { classes.add(name); },
				remove(name) { classes.delete(name); },
				contains(name) { return classes.has(name); },
			},
			getBoundingClientRect() {
				return { left: 0, top: 0, width: 180, height: 60, right: 180, bottom: 60 };
			},
		};
	}

	const body = {
		appendChild(node) {
			if (node && node.id === 'dss-tooltip') tooltip = node;
			return node;
		},
	};

	const documentMock = {
		body,
		activeElement: body,
		getElementById(id) {
			return id === 'dss-tooltip' ? tooltip : null;
		},
		createElement() {
			return makeTooltipEl();
		},
		querySelector() {
			return null;
		},
		addEventListener(type, fn) {
			if (!docListeners.has(type)) docListeners.set(type, new Set());
			docListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			if (docListeners.has(type)) docListeners.get(type).delete(fn);
		},
		dispatch(type, ev) {
			const set = docListeners.get(type);
			if (!set) return;
			for (const fn of Array.from(set)) fn(ev);
		},
		listenerCount(type) {
			return docListeners.has(type) ? docListeners.get(type).size : 0;
		},
	};

	const windowMock = {
		innerWidth: 1280,
		innerHeight: 800,
		addEventListener(type, fn) {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type).add(fn);
		},
		removeEventListener(type, fn) {
			if (winListeners.has(type)) winListeners.get(type).delete(fn);
		},
		dispatch(type, ev) {
			const set = winListeners.get(type);
			if (!set) return;
			for (const fn of Array.from(set)) fn(ev);
		},
		listenerCount(type) {
			return winListeners.has(type) ? winListeners.get(type).size : 0;
		},
	};

	return {
		document: documentMock,
		window: windowMock,
		isVisible() {
			return !!(tooltip && tooltip.classList.contains('show'));
		},
		tooltip() {
			return tooltip;
		},
	};
}

function makeTarget({ focusVisible = true, rect = { left: 12, top: 720, width: 120, height: 32, right: 132, bottom: 752 } } = {}) {
	const node = {
		isConnected: true,
		focusVisible,
		onFocusHandler: null,
		matches(selector) {
			if (selector === ':focus-visible') return node.focusVisible;
			return false;
		},
		getBoundingClientRect() {
			return rect;
		},
		focus: vi.fn(function () {
			if (typeof node.onFocusHandler === 'function') {
				node.onFocusHandler({ type: 'focus', currentTarget: node, clientX: 0, clientY: 0 });
			}
		}),
	};
	return node;
}

function runWithHooks(renderFn) {
	const refs = [];
	const memos = [];
	const effects = [];
	const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;

	return function invoke(args) {
		let refIdx = 0;
		let memoIdx = 0;
		effects.length = 0;
		const prevDispatcher = internals.ReactCurrentDispatcher.current;
		internals.ReactCurrentDispatcher.current = {
			useRef(init) {
				const i = refIdx++;
				if (!(i in refs)) refs[i] = { current: init };
				return refs[i];
			},
			useMemo(fn, deps) {
				const i = memoIdx++;
				const prev = memos[i];
				const same = prev && prev.deps && deps && prev.deps.length === deps.length && prev.deps.every((d, idx) => Object.is(d, deps[idx]));
				if (!same) memos[i] = { value: fn(), deps };
				return memos[i].value;
			},
			useCallback(fn) { return fn; },
			useEffect(fn) { effects.push(fn); },
			useLayoutEffect(fn) { effects.push(fn); },
			useContext() { return null; },
			useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
		};
		try {
			const result = renderFn(args);
			return { result, effects: effects.slice(), refs };
		} finally {
			internals.ReactCurrentDispatcher.current = prevDispatcher;
		}
	};
}

let env;
let prevDocument;
let prevWindow;

beforeEach(() => {
	vi.useFakeTimers();
	prevDocument = globalThis.document;
	prevWindow = globalThis.window;
	env = createDomEnv();
	globalThis.document = env.document;
	globalThis.window = env.window;
	hideTip();
});

afterEach(() => {
	hideTip();
	vi.useRealTimers();
	if (prevDocument === undefined) delete globalThis.document;
	else globalThis.document = prevDocument;
	if (prevWindow === undefined) delete globalThis.window;
	else globalThis.window = prevWindow;
});

test('delayed tooltip waits 400ms, tracks latest coordinates, and cancels on leave or pointerdown', () => {
	const trigger = makeTarget();
	const props = tipProps(() => tipRows('余额', [['DeepSeek', '¥25.00']]), { delayMs: 400 });

	props.onMouseEnter({ currentTarget: trigger, clientX: 40, clientY: 100 });
	expect(env.isVisible()).toBe(false);

	// Sweeping across and leaving before 400ms never pops the card.
	vi.advanceTimersByTime(250);
	props.onMouseMove({ currentTarget: trigger, clientX: 60, clientY: 110 });
	expect(env.isVisible()).toBe(false);
	props.onMouseLeave({ currentTarget: trigger });
	vi.advanceTimersByTime(500);
	expect(env.isVisible()).toBe(false);
	expect(env.document.listenerCount('keydown')).toBe(0);

	// Deliberate dwell shows at the latest pointer position at 400ms.
	props.onMouseEnter({ currentTarget: trigger, clientX: 50, clientY: 120 });
	vi.advanceTimersByTime(200);
	props.onMouseMove({ currentTarget: trigger, clientX: 90, clientY: 150 });
	vi.advanceTimersByTime(199);
	expect(env.isVisible()).toBe(false);
	vi.advanceTimersByTime(1);
	expect(env.isVisible()).toBe(true);
	expect(env.tooltip().getAttribute('role')).toBe('tooltip');
	expect(env.tooltip().style.left).toBe('104px');
	expect(env.tooltip().style.top).toBe('164px');

	// Once visible, pointer movement updates position immediately without resetting delay.
	props.onMouseMove({ currentTarget: trigger, clientX: 110, clientY: 170 });
	expect(env.tooltip().style.left).toBe('124px');

	// Clicking suppresses both tooltip and any 1px jitter before mouseup.
	props.onPointerDown({ currentTarget: trigger });
	expect(env.isVisible()).toBe(false);
	props.onMouseMove({ currentTarget: trigger, clientX: 111, clientY: 171 });
	vi.advanceTimersByTime(500);
	expect(env.isVisible()).toBe(false);
});

test('instant tooltips without delayMs still appear immediately on hover', () => {
	const bar = makeTarget();
	const props = tipProps(() => tipRows('10:00–10:30', []));
	props.onMouseEnter({ currentTarget: bar, clientX: 200, clientY: 200 });
	expect(env.isVisible()).toBe(true);
	props.onMouseLeave({ currentTarget: bar });
	expect(env.isVisible()).toBe(false);
});

test('focus tooltip requires :focus-visible and stays hidden on dialog focus restoration even after Escape', () => {
	const trigger = makeTarget({ focusVisible: false });
	const props = tipProps(() => tipRows('余额', [['DeepSeek', '¥25.00']]), { delayMs: 400 });
	trigger.onFocusHandler = props.onFocus;

	// Mouse-triggered focus (:focus-visible === false) never pops a tooltip.
	trigger.focus();
	expect(env.isVisible()).toBe(false);

	// Escape-triggered dialog dismissal restores focus when :focus-visible is true,
	// yet useDialogFocus suppresses the ghost tooltip while still restoring focus.
	trigger.focusVisible = true;
	env.document.activeElement = trigger;
	const panel = {
		isConnected: true,
		querySelector: () => null,
		querySelectorAll: () => [],
		focus: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	};
	const panelRef = { current: panel };
	const invokeDialog = runWithHooks(({ open }) => useDialogFocus(panelRef, open));
	const mounted = invokeDialog({ open: true });
	const cleanups = mounted.effects.map((fn) => fn()).filter((fn) => typeof fn === 'function');
	expect(cleanups).toHaveLength(1);
	// Mark user-initiated dismiss (Escape / close button / scrim) and run cleanup.
	mounted.result();
	trigger.focus.mockClear();
	cleanups[0]();

	expect(trigger.focus).toHaveBeenCalledTimes(1);
	expect(env.isVisible()).toBe(false);

	// Subsequent real keyboard Tab navigation back onto trigger still works.
	props.onBlur({ currentTarget: trigger });
	trigger.focus();
	expect(env.isVisible()).toBe(true);
});

test('Escape and window blur dismiss open or pending tooltips and clean up listeners', () => {
	const trigger = makeTarget();
	const props = tipProps(() => tipRows('余额', [['DeepSeek', '¥25.00']]), { delayMs: 400 });

	// Escape while pending cancels the hover timer.
	props.onMouseEnter({ currentTarget: trigger, clientX: 80, clientY: 80 });
	expect(env.document.listenerCount('keydown')).toBe(1);
	const preventDefault = vi.fn();
	const stopPropagation = vi.fn();
	env.document.dispatch('keydown', { key: 'Escape', preventDefault, stopPropagation });
	expect(preventDefault).not.toHaveBeenCalled();
	expect(stopPropagation).not.toHaveBeenCalled();
	vi.advanceTimersByTime(500);
	expect(env.isVisible()).toBe(false);
	expect(env.document.listenerCount('keydown')).toBe(0);

	// Escape while visible dismisses the tooltip without re-opening on 1px mousemove.
	props.onMouseLeave({ currentTarget: trigger });
	props.onMouseEnter({ currentTarget: trigger, clientX: 80, clientY: 80 });
	vi.advanceTimersByTime(400);
	expect(env.isVisible()).toBe(true);
	env.document.dispatch('keydown', { key: 'Escape' });
	expect(env.isVisible()).toBe(false);
	props.onMouseMove({ currentTarget: trigger, clientX: 81, clientY: 81 });
	vi.advanceTimersByTime(500);
	expect(env.isVisible()).toBe(false);

	// Window blur hides a visible tooltip and detaches global listeners.
	showTipRaw(tipRows('提示', []), { clientX: 100, clientY: 100 }, trigger);
	expect(env.isVisible()).toBe(true);
	expect(env.window.listenerCount('blur')).toBe(1);
	env.window.dispatch('blur', {});
	expect(env.isVisible()).toBe(false);
	expect(env.window.listenerCount('blur')).toBe(0);
	expect(env.document.listenerCount('keydown')).toBe(0);
});

test('StatsTrigger uses 400ms delay, blocks hover while panel is open, and hides on open transition', () => {
	const NOW = Date.parse('2026-12-21T10:00:00+08:00');
	const glance = normalizeGlance({
		at: NOW,
		rows: [{ id: 'deepseek-official', name: 'DeepSeek', family: 'deepseek', currency: 'CNY', remaining: 25, kind: null, days: null }],
	});
	const t = (key) => zh[key] ?? key;
	const trigger = makeTarget();
	const onOpen = vi.fn();
	const invokeTrigger = runWithHooks(({ open }) => StatsTrigger({
		wide: true,
		t,
		onOpen,
		useStatsOpen: (sel) => sel({ open }),
		useBalanceGlance: (sel) => sel(glance),
	}));

	const closed = invokeTrigger({ open: false });
	const btnProps = closed.result.props;
	btnProps.onMouseEnter({ currentTarget: trigger, clientX: 60, clientY: 700 });
	vi.advanceTimersByTime(399);
	expect(env.isVisible()).toBe(false);
	vi.advanceTimersByTime(1);
	expect(env.isVisible()).toBe(true);

	// Opening the panel hides the tooltip and suppresses hover while open.
	const opened = invokeTrigger({ open: true });
	opened.effects.forEach((fn) => fn());
	expect(env.isVisible()).toBe(false);
	opened.result.props.onMouseEnter({ currentTarget: trigger, clientX: 60, clientY: 700 });
	vi.advanceTimersByTime(600);
	expect(env.isVisible()).toBe(false);
	expect(suppressNextFocusTip).toBeTypeOf('function');
});
