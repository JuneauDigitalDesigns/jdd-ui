import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

/**
 * The "Text me back" tab (v1.12.0). Drives the real form in a DOM, like the call-consent tests.
 */

const dom = new JSDOM('<!doctype html><body></body>', {
  url: 'https://acme.example/contact?utm_source=mail',
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  location: dom.window.location,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { LeadForm } = await import('../src/LeadForm.tsx');

let posts;
let root;
let container;
const realFetch = globalThis.fetch;

beforeEach(() => {
  posts = [];
  process.env.NEXT_PUBLIC_BRAND_NAME = 'Acme Plumbing';
  process.env.NEXT_PUBLIC_LEAD_TEXTBACK = 'on';
  globalThis.fetch = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return new Response('{"ok":true}', { status: 200 });
  };
  container = dom.window.document.createElement('div');
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  globalThis.fetch = realFetch;
  delete process.env.NEXT_PUBLIC_BRAND_NAME;
  delete process.env.NEXT_PUBLIC_LEAD_TEXTBACK;
});

const render = (props) =>
  act(async () => root.render(h(LeadForm, { submitLabel: 'Go', ...props })));

function type(selector, value) {
  const el = container.querySelector(selector);
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

const fill = (field, value) =>
  act(async () => {
    type('input[name="name"]', 'Dana');
    type(field, value);
  });

const submit = () =>
  act(async () => {
    container
      .querySelector('form')
      .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    // Hashing is real Web Crypto, which resolves outside the microtask queue. Long enough for
    // a submission to reach fetch, so a "nothing was posted" assertion means something.
    await new Promise((done) => setTimeout(done, 100));
  });

const tick = () => act(async () => container.querySelector('input[name="callConsent"]').click());

const { createHash } = await import('node:crypto');
const { leadTextConsentText } = await import('../src/lead-consent-text.ts');

const tab = (name) => [...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name);
const openText = () => act(async () => tab('Text me back').click());
const tickText = () => act(async () => container.querySelector('input[name="textConsent"]').click());
const tickCall = () => act(async () => container.querySelector('input[name="callConsent"]').click());

function respondWith(body) {
  globalThis.fetch = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return Response.json(body);
  };
}

/* ── when the tab is drawn ─────────────────────────────────────────────────── */

test('no flag (the campaign is not verified): no tabs, and the form is the call form as it was', async () => {
  delete process.env.NEXT_PUBLIC_LEAD_TEXTBACK;
  await render({ mode: 'phone' });
  assert.equal(container.querySelector('[role="tablist"]'), null);
  assert.equal(container.querySelector('input[name="textConsent"]'), null);
  await fill('input[name="phone"]', '4075550188');
  await tickCall();
  await submit();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.contactMethod, undefined);
  assert.equal(posts[0].body.textConsent, undefined);
});

test('a flag other than "on" draws nothing', async () => {
  process.env.NEXT_PUBLIC_LEAD_TEXTBACK = 'yes';
  await render({ mode: 'phone' });
  assert.equal(container.querySelector('[role="tablist"]'), null);
});

test('Starter and website forms never get the tabs, flag or not', async () => {
  await render({ mode: 'email' });
  assert.equal(container.querySelector('[role="tablist"]'), null);
  assert.equal(container.querySelector('input[name="textConsent"]'), null);
});

test('with the flag, Growth gets two tabs and starts on the call', async () => {
  await render({ mode: 'phone' });
  const tabs = [...container.querySelectorAll('[role="tab"]')];
  assert.deepEqual(tabs.map((t) => t.textContent), ['Call me back', 'Text me back']);
  assert.equal(tab('Call me back').getAttribute('aria-selected'), 'true');
  assert.ok(container.querySelector('input[name="callConsent"]'));
  assert.equal(container.querySelector('input[name="textConsent"]'), null);
});

/* ── consent ───────────────────────────────────────────────────────────────── */

test('the Text tab posts nothing until its box is ticked, and says why', async () => {
  await render({ mode: 'phone' });
  await openText();
  assert.equal(container.querySelector('input[name="callConsent"]'), null, 'never both boxes');
  await fill('input[name="phone"]', '4075550188');
  await submit();
  assert.equal(posts.length, 0);
  assert.match(container.textContent, /Please tick this box so we can text you back\./);
});

test('ticked: posts the text proof and the method, never a call consent', async () => {
  await render({ mode: 'phone' });
  await openText();
  await fill('input[name="phone"]', '4075550188');
  await tickText();
  const words = leadTextConsentText('Acme Plumbing');
  assert.ok(container.textContent.includes(words), 'the box shows the exact words that are hashed');
  await submit();

  assert.equal(posts.length, 1);
  const { textConsent, callConsent, contactMethod, consent } = posts[0].body;
  assert.equal(contactMethod, 'text');
  assert.equal(callConsent, undefined);
  assert.equal(textConsent.basis, 'web-form-checkbox');
  assert.equal(textConsent.textVersion, 'lead-text-consent-v1');
  assert.equal(textConsent.pageUrl, 'https://acme.example/contact');
  assert.equal(textConsent.textHash, createHash('sha256').update(words).digest('hex'), 'the hash of the words on screen');
  assert.equal(consent.textVersion, 'lead-sms-consent-v2', 'the SMS notice still posts');
});

test('a box ticked on the Call tab does not carry over as consent to text', async () => {
  await render({ mode: 'phone' });
  await tickCall();
  await openText();
  await fill('input[name="phone"]', '4075550188');
  await submit();
  assert.equal(posts.length, 0);
});

test('switching back to Call posts a call, not a text', async () => {
  await render({ mode: 'phone' });
  await openText();
  await tickText();
  await act(async () => tab('Call me back').click());
  await fill('input[name="phone"]', '4075550188');
  await tickCall();
  await submit();
  assert.equal(posts[0].body.contactMethod, undefined);
  assert.equal(posts[0].body.textConsent, undefined);
  assert.ok(posts[0].body.callConsent);
});

/* ── what the visitor is told ──────────────────────────────────────────────── */

async function submitText() {
  await render({ mode: 'phone' });
  await openText();
  await fill('input[name="phone"]', '4075550188');
  await tickText();
  await submit();
}

test('sent: says a text is on its way', async () => {
  respondWith({ ok: true, textBack: 'sent' });
  await submitText();
  assert.match(container.textContent, /We.ve just sent you a text\./);
  assert.doesNotMatch(container.textContent, /Expect a call/);
});

test("held: says the text couldn't go and offers the message box on the same lead", async () => {
  const LEAD_ID = '11111111-2222-4333-8444-555555555555';
  respondWith({ ok: true, textBack: 'unavailable', followUpId: LEAD_ID });
  await submitText();
  assert.match(container.textContent, /We couldn.t send that text\./);
  assert.ok(container.querySelector('textarea[name="fallbackMessage"]'));
});

test('a route that knows nothing of text-backs never makes the form claim a text was sent', async () => {
  respondWith({ ok: true });
  await submitText();
  assert.doesNotMatch(container.textContent, /sent you a text/);
  assert.doesNotMatch(container.textContent, /Expect a call/);
});

test('arrow keys move between the tabs', async () => {
  await render({ mode: 'phone' });
  await act(async () => {
    tab('Call me back').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  assert.equal(tab('Text me back').getAttribute('aria-selected'), 'true');
});
