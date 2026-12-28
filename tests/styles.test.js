import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { css } = require('../src/client-styles.cjs');

// Minimal rule walker: enough to associate a declaration with its selector
// without pulling in a CSS parser dependency.
function rules(source) {
	const out = [];
	const atStack = [];
	const ruleStack = [];
	let buffer = '';
	for (let i = 0; i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') {
			const selector = buffer.trim();
			buffer = '';
			if (selector.startsWith('@')) atStack.push(selector);
			else ruleStack.push({ selector, declarations: '', at: atStack.slice() });
		} else if (ch === '}') {
			if (ruleStack.length) {
				const rule = ruleStack.pop();
				out.push({ selector: rule.at.concat(rule.selector).join(' >> '), declarations: rule.declarations });
			} else if (atStack.length) {
				atStack.pop();
			}
			buffer = '';
		} else if (ruleStack.length) {
			ruleStack[ruleStack.length - 1].declarations += ch;
		} else {
			buffer += ch;
		}
	}
	return out;
}

const parsed = rules(css);

test('every font-size uses the six-step scale, an em value, or inherit', () => {
	const allowedToken = /^var\(--dss-fs-(xs|sm|md|lg|xl|2xl)\)$/;
	const allowedEm = /^-?(?:\d+(?:\.\d+)?|\.\d+)em$/;
	const offenders = [];
	for (const rule of parsed) {
		for (const match of rule.declarations.matchAll(/(?:^|;)\s*font-size\s*:\s*([^;}]+)/g)) {
			const value = match[1].trim();
			if (allowedToken.test(value) || allowedEm.test(value) || value === 'inherit') continue;
			// The sidebar trigger is the only exception: it stays at 14px so it
			// lines up with the host's sidebar typography.
			if (value === '14px' && rule.selector.includes('.dss-trigger')) continue;
			offenders.push(rule.selector + ' -> ' + value);
		}
	}
	expect(offenders).toEqual([]);
});

test('the six font-size tokens are defined at the documented sizes', () => {
	for (const [name, size] of Object.entries({ xs: 11, sm: 12, md: 13, lg: 15, xl: 20, '2xl': 28 })) {
		expect(css).toContain('--dss-fs-' + name + ': ' + size + 'px');
	}
});

test('host-variable fallbacks keep their a833247 values', () => {
	const legacy = [
		['--dss-mask', 'var(--dsw-alias-bg-mask-1, rgba(10,12,16,.65))'],
		['--dss-shadow', 'var(--dsw-shadow-lv3, 0 20px 60px rgba(0,0,0,.5))'],
		['--dss-shadow-pop', '0 8px 24px rgba(0,0,0,.45)'],
		['--dss-hover', 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08))'],
		['--dss-hover-soft', 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.06))'],
		['--dss-hover-row', 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.04))'],
		['--dss-active', 'var(--dsw-alias-interactive-bg-active, rgba(255,255,255,.12))'],
		['--dss-surface', 'rgba(255,255,255,.015)'],
		['--dss-scroll', 'rgba(166,173,187,.28)'],
		['--dss-scroll-hover', 'rgba(166,173,187,.5)']
	];
	for (const [name, value] of legacy) {
		const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		expect(css.match(new RegExp(name + ':\\s*' + escaped + ';', 'g'))).toHaveLength(1);
	}
});

test('hover tooltip cards use matching light/dark surface tokens instead of inverted host tooltip bg', () => {
	// DSH defines --dsw-alias-tooltip-bg as dark charcoal even in light theme;
	// pairing it with light-mode --dss-text caused black-on-black hover cards.
	expect(css).not.toContain('--dsw-alias-tooltip-bg');
	const darkTokens = parsed.find(rule => rule.selector.includes(':where(.dss-overlay'));
	const lightTokens = parsed.find(rule => rule.selector.includes('body:not([data-ds-dark-theme])'));
	expect(darkTokens.declarations).toContain('--dss-tip-bg: var(--dsw-alias-bg-layer-2, #1d222c)');
	expect(lightTokens.declarations).toContain('--dss-tip-bg: var(--dsw-alias-bg-layer-1, #ffffff)');
	expect(lightTokens.declarations).toContain('--dss-shadow-pop:');
	const tt = parsed.find(rule => rule.selector === '.dss-tt');
	expect(tt.declarations).toContain('background:var(--dss-tip-bg)');
	expect(tt.declarations).toContain('color:var(--dss-text)');
	const rowLabel = parsed.find(rule => rule.selector === '.dss-tip-row>span');
	expect(rowLabel.declarations).toContain('white-space:nowrap');
	const rowVal = parsed.find(rule => rule.selector === '.dss-tip-row b');
	expect(rowVal.declarations).toContain('text-align:right');
});

test('token chart uses deeper blue for cache hit and lighter blue for uncached input in both themes', () => {
	const luminance = (hex) => {
		const n = parseInt(hex.slice(1), 16);
		const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
			const s = v / 255;
			return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
		});
		return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
	};
	const readHex = (decl, name) => decl.match(new RegExp(name + ':\\s*(#[0-9a-fA-F]{6})'))?.[1];
	const darkTokens = parsed.find(rule => rule.selector.includes(':where(.dss-overlay'));
	const lightTokens = parsed.find(rule => rule.selector.includes('body:not([data-ds-dark-theme])'));
	for (const block of [darkTokens, lightTokens]) {
		const cacheHex = readHex(block.declarations, '--dss-chart-cache');
		const uncachedHex = readHex(block.declarations, '--dss-chart-input');
		expect(cacheHex).toBeTruthy();
		expect(uncachedHex).toBeTruthy();
		expect(luminance(cacheHex)).toBeLessThan(luminance(uncachedHex));
	}
});

test('every referenced --dss-* token is defined', () => {
	const defined = new Set([...css.matchAll(/--dss-([a-z0-9-]+)\s*:/g)].map(match => match[1]));
	const referenced = new Set([...css.matchAll(/var\(--dss-([a-z0-9-]+)/g)].map(match => match[1]));
	expect([...referenced].filter(name => !defined.has(name))).toEqual([]);
});

test('component rules use tokens instead of host --dsw-* variables directly', () => {
	const tokenRules = parsed.filter(rule => rule.selector.includes(':where(.dss-overlay') || rule.selector.includes('body:not([data-ds-dark-theme])'));
	const offenders = parsed
		.filter(rule => !tokenRules.includes(rule) && rule.declarations.includes('var(--dsw-'))
		.map(rule => rule.selector);
	expect(offenders).toEqual([]);
});

test('inline font sizes in src/*.cjs are never below 11px', () => {
	const directory = path.join(process.cwd(), 'src');
	const offenders = [];
	for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.cjs'))) {
		const source = fs.readFileSync(path.join(directory, file), 'utf8');
		for (const match of source.matchAll(/fontSize\s*:\s*(?:"|')?([0-9.]+)(?:px)?(?:"|')?/g)) {
			if (Number(match[1]) < 11) offenders.push(file + ': ' + match[0]);
		}
	}
	expect(offenders).toEqual([]);
});

test('client.cjs no longer contains CSS rule fragments', () => {
	const source = fs.readFileSync(path.join(process.cwd(), 'src/client.cjs'), 'utf8');
	expect([...source.matchAll(/\.dss-[a-z0-9-]+\s*\{/g)].map(match => match[0])).toEqual([]);
});

test('state modifiers are always compounded with a dss- class', () => {
	const offenders = [];
	for (const rule of parsed) {
		const selector = rule.selector.split(' >> ').pop();
		for (const part of selector.split(',')) {
			const compound = part.trim();
			if (!compound.includes('.is-')) continue;
			for (const token of compound.split(/[\s>+~]+/)) {
				const index = token.indexOf('.is-');
				if (index < 0) continue;
				if (!/\.dss-[a-z0-9-]+/.test(token.slice(0, index))) offenders.push(rule.selector);
			}
		}
	}
	expect(offenders).toEqual([]);
});

test('styles never use color-mix()', () => {
	expect(css).not.toContain('color-mix(');
});

test('type selectors never start with dss-', () => {
	const offenders = [];
	for (const rule of parsed) {
		const selector = rule.selector.split(' >> ').pop();
		for (const part of selector.split(',')) {
			for (const match of part.matchAll(/(^|[\s>+~,(])(dss-[a-z0-9-]+)/g)) {
				offenders.push(rule.selector + ' -> ' + match[2]);
			}
		}
	}
	expect(offenders).toEqual([]);
});

test('legacy balance and trends selectors and tokens are gone', () => {
	for (const banned of ['dss-balance', 'dss-provider-picker', 'dss-quota', '--dss-hero-', '--dss-balance-',
		'dss-hero', 'dss-metric', 'dss-section', 'dss-sec-', 'dss-trend', 'dss-duo-', 'dss-cal', 'dss-hm-',
		'dss-mchart', 'dss-ring', 'dss-model-', 'dss-ml-', '--dss-heat-', '--dss-chart-reasoning']) {
		expect(css).not.toContain(banned);
	}
});

test('balance rules never create a second scroll container', () => {
	const offenders = parsed
		.filter(rule => rule.selector.includes('.dss-bal'))
		.filter(rule => /(?:^|;)\s*overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/.test(rule.declarations))
		.map(rule => rule.selector);
	expect(offenders).toEqual([]);
});

test('trends only scrolls inside the bounded model breakdown card', () => {
	const offenders = parsed
		.filter(rule => rule.selector.includes('.dss-tr-'))
		.filter(rule => !rule.selector.includes('.dss-tr-mscroll'))
		.filter(rule => /(?:^|;)\s*overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/.test(rule.declarations))
		.map(rule => rule.selector);
	expect(offenders).toEqual([]);
	const scroller = parsed.find(rule => rule.selector === '.dss-tr-mscroll');
	expect(scroller.declarations).toContain('max-height:var(--dss-tr-mscroll-max)');
	expect(scroller.declarations).toContain('overflow-y:auto');
	expect(scroller.declarations).toContain('overscroll-behavior:contain');
	expect(scroller.declarations).toContain('container-type:scroll-state');
	expect(scroller.declarations).not.toContain('scrollbar-gutter:stable');
	const stickyHead = parsed.find(rule => rule.selector === '.dss-tr-mscroll .dss-tr-mtable th');
	expect(stickyHead.declarations).toContain('position:sticky');
	expect(stickyHead.declarations).toContain('top:0');
});

test('two-child KPI cards vertically center the primary value instead of pinning it to the bottom', () => {
	const kpiValLast = parsed.find(rule => rule.selector === '.dss-kpi-v:last-child');
	expect(kpiValLast).toBeTruthy();
	expect(kpiValLast.declarations).toContain('margin:auto 0');
});

test('pricing drawer is 560px wide with one body scroll container', () => {
	const drawer = parsed.find(rule => rule.selector === '.dss-drawer');
	expect(drawer.declarations).toContain('width:min(560px,100%)');
	const body = parsed.find(rule => rule.selector === '.dss-drawer-body');
	expect(body.declarations).toMatch(/(?:^|;)\s*overflow-y\s*:\s*auto/);
});

test('pricing lists and details never create a second scroll container', () => {
	const offenders = parsed
		.filter(rule => rule.selector.includes('.dss-price'))
		.filter(rule => !rule.selector.includes('.dss-pricing-error'))
		.filter(rule => /(?:^|;)\s*overflow(?:-[xy])?\s*:\s*(?:auto|scroll)\b/.test(rule.declarations))
		.map(rule => rule.selector);
	expect(offenders).toEqual([]);
});

test('model rows keep a 48px hit area, thin separators and a three-column section nav', () => {
	const row = parsed.find(rule => rule.selector === '.dss-price-model-row');
	expect(row.declarations).toContain('min-height:48px');
	expect(row.declarations).toContain('border-bottom:1px solid var(--dss-line-soft)');
	const nav = parsed.find(rule => rule.selector === '.dss-price-nav');
	expect(nav.declarations).toContain('grid-template-columns:repeat(3,minmax(0,1fr))');
	expect(nav.declarations).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:auto|scroll)/);
});

test('pricing tags keep semantic colors and the xs size', () => {
	const used = parsed.find(rule => rule.selector === '.dss-price-used-tag');
	expect(used.declarations).toContain('font-size:var(--dss-fs-xs)');
	expect(used.declarations).toContain('color:var(--dss-info)');
	expect(used.declarations).toContain('background:var(--dss-info-soft)');
	expect(used.declarations).toContain('border:1px solid var(--dss-info-line)');
	const provisional = parsed.find(rule => rule.selector === '.dss-price-provisional');
	expect(provisional.declarations).toContain('font-size:var(--dss-fs-xs)');
	expect(provisional.declarations).toContain('color:var(--dss-warn)');
	expect(provisional.declarations).toContain('background:var(--dss-warn-soft)');
	expect(provisional.declarations).toContain('border:1px solid var(--dss-warn-line)');
});

test('pricing footer stays in layout and never overlays the body', () => {
	const commit = parsed.find(rule => rule.selector === '.dss-price-commit');
	expect(commit.declarations).toContain('flex:none');
	expect(commit.declarations).not.toContain('position:absolute');
});

test('overlay and panel opt out of Electron window drag and respect desktop top inset', () => {
	expect(css).toContain('--dss-overlay-top: max(6vh, var(--dsh-frame-overlay-top, 6vh))');
	const overlay = parsed.find(rule => rule.selector === '.dss-overlay');
	expect(overlay.declarations).toContain('padding:var(--dss-overlay-top) 3vw 4vh');
	expect(overlay.declarations).toContain('-webkit-app-region:no-drag');
	expect(overlay.declarations).toContain('app-region:no-drag');
	const panelRules = parsed
		.filter(rule => rule.selector.replace(/\/\*[\s\S]*?\*\//g, '').trim() === '.dss-panel')
		.map(r => r.declarations)
		.join(';');
	expect(panelRules).toContain('-webkit-app-region:no-drag');
	expect(panelRules).toContain('app-region:no-drag');
	expect(panelRules).toContain('calc(100dvh - var(--dss-overlay-top) - 4vh)');
});

test('focus rings stay visible where the container clips its content', () => {
	const declarations = selector => parsed.filter(rule => rule.selector.replace(/\/\*[\s\S]*?\*\//g, '').trim() === selector).map(rule => rule.declarations).join(';');
	// The tab strip scrolls sideways, so a ring outside the button is cut off.
	expect(declarations('.dss-tabs')).toContain('overflow-x:auto');
	expect(declarations('.dss-tabs button:focus-visible')).toContain('outline-offset:-2px');
	// The model table scrolls inside a card that hides its overflow; the card shows the ring.
	expect(declarations('.dss-tr-mcard')).toContain('overflow:hidden');
	expect(declarations('.dss-tr-mcard:has(>.dss-tr-mscroll:focus-visible)')).toContain('outline:2px solid var(--dss-accent)');
});

test('only heatmap days with usage light up on hover', () => {
	// Brightening an empty cell's light grey turns it white, and the day seems to vanish.
	const hover = parsed.filter(rule => /\.dss-tr-cell:hover/.test(rule.selector));
	expect(hover).toHaveLength(1);
	expect(hover[0].selector).toContain('button.dss-tr-cell:hover');
});
