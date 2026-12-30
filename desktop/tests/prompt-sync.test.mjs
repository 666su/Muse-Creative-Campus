import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptCenter } from '../prompt-sync.mjs';

const ACCOUNT_A = 'a1111111-1111-4111-8111-111111111111';
const ACCOUNT_B = 'b2222222-2222-4222-8222-222222222222';
const PROMPT = {
  id: 'c-synthetic-choice',
  type: 'choice',
  title: 'Synthetic prompt',
  options: [{ label: 'Option A' }, { label: 'Option B' }],
};
function harness() {
  let clock = 1_000_000;
  const center = createPromptCenter({ now: () => clock, maxAgeMs: 15_000 });
  const advance = (ms) => { clock += ms; };
  const snapshot = (overrides = {}) => ({
    pageId: 'page-1',
    seq: 1,
    capturedAt: clock,
    pageActive: true,
    prompts: [PROMPT],
    confirmations: [],
    ...overrides,
  });
  const accept = (overrides = {}, accountId = ACCOUNT_A, senderId = 1) => center.acceptSnapshot({
    accountId,
    senderId,
    payload: snapshot({ capturedAt: clock, ...overrides }),
  });
  return { center, advance, accept, snapshot };
}

function listPrompts(center) {
  return center.buildAccountList(new Map()).flatMap((item) => item.prompts);
}

test('click is only an attempt; delayed reliable confirmation retires it once', () => {
  const { center, advance, accept } = harness();
  assert.equal(accept().accepted, true);
  const claimed = center.beginChoose({
    accountId: ACCOUNT_A,
    promptId: PROMPT.id,
    optionIndex: 0,
    expectedLabel: 'Option A',
  });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.senderId, 1);
  assert.equal(center.beginChoose({
    accountId: ACCOUNT_A,
    promptId: PROMPT.id,
    optionIndex: 0,
    expectedLabel: 'Option A',
  }).busy, true, 'concurrent claim is rejected');
  assert.equal(center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 }), true);

  let prompts = listPrompts(center);
  assert.equal(prompts[0].actionState, 'clicked');
  assert.equal(prompts[0].confirmationState, 'awaiting');
  assert.equal(prompts[0].actionLabel, 'Option A');
  const duplicate = center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 1 });
  assert.equal(duplicate.alreadyClicked, true);

  advance(500);
  assert.equal(accept({ seq: 2 }).accepted, true);
  prompts = listPrompts(center);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].confirmationState, 'awaiting', 'still pending on the page is not confirmation');

  advance(500);
  assert.equal(accept({
    seq: 3,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'selected', optionIndex: 0, optionLabel: 'Option A' }],
  }).accepted, true);
  assert.equal(listPrompts(center).length, 0, 'explicit selected state retires the card');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyConfirmed, true);
});

test('page never confirms: absence, disconnect, reopen and old snapshots never unlock or clear the attempt', () => {
  const { center, advance, accept } = harness();
  accept();
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' }).ok, true);
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });

  advance(400);
  accept({ seq: 2, prompts: [], confirmations: [] });
  let prompt = listPrompts(center)[0];
  assert.equal(prompt.actionState, 'clicked');
  assert.equal(prompt.confirmationState, 'unconfirmed');
  assert.equal(prompt.actionDetail, 'page_no_longer_pending_without_evidence');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyClicked, true);

  advance(300);
  const freshEmpty = accept({ seq: 3, prompts: [], confirmations: [] });
  assert.equal(freshEmpty.accepted, true, 'fresh empty snapshot is accepted as state, not confirmation');
  assert.equal(listPrompts(center).length, 1);

  center.detachAccount(ACCOUNT_A, 'window_closed');
  prompt = listPrompts(center)[0];
  assert.equal(prompt.confirmationState, 'unconfirmed');
  assert.equal(prompt.actionDetail, 'window_closed');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyClicked, true);

  advance(1000);
  const reopened = { ...PROMPT, id: 'c-synthetic-choice-reopened', title: 'Synthetic reopened card' };
  assert.equal(accept({ pageId: 'page-2', seq: 1, prompts: [reopened], confirmations: [] }, ACCOUNT_A, 2).accepted, true);
  prompt = listPrompts(center).find((item) => item.id === PROMPT.id);
  assert.equal(prompt.actionState, 'clicked', 'old attempt remains explicitly unconfirmed');
  assert.equal(listPrompts(center).find((item) => item.id === reopened.id).actionState, undefined, 'new DOM/page card is a new lifecycle item');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyClicked, true);

  // A stale capture and a replayed sequence cannot confirm or change the attempt.
  assert.equal(accept({ pageId: 'page-2', seq: 2, prompts: [], confirmations: [], capturedAt: 1 }, ACCOUNT_A, 2).accepted, false);
  assert.equal(accept({ pageId: 'page-2', seq: 1, prompts: [], confirmations: [], capturedAt: 1_001_600 }, ACCOUNT_A, 2).accepted, false);
  assert.equal(listPrompts(center).find((item) => item.id === PROMPT.id).actionState, 'clicked');
});

test('reliable confirmation must match the same account, prompt, option and a post-click snapshot', () => {
  const { center, advance, accept } = harness();
  accept();
  center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' });
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });

  // Wrong option label, another account, and stale evidence are ignored.
  advance(300);
  accept({
    seq: 2,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'selected', optionIndex: 1, optionLabel: 'Option B' }],
  });
  assert.equal(listPrompts(center)[0].confirmationState, 'unconfirmed');
  const otherAccount = accept({
    pageId: 'other-page',
    seq: 1,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'selected', optionIndex: 0, optionLabel: 'Option A' }],
  }, ACCOUNT_B, 9);
  assert.equal(otherAccount.accepted, true);
  assert.equal(listPrompts(center).some((item) => item.actionState === 'clicked'), true);

  advance(300);
  accept({
    seq: 3,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'completed', optionIndex: 0, optionLabel: 'Option A' }],
  });
  assert.equal(listPrompts(center).length, 0);
});

test('same account popup snapshots cannot clear the original page attempt, while another account is independent', () => {
  const { center, advance, accept } = harness();
  accept();
  center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' });
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });

  advance(200);
  assert.equal(accept({ pageId: 'popup-page', seq: 1, prompts: [], confirmations: [] }, ACCOUNT_A, 2).accepted, true);
  let prompts = listPrompts(center);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].actionState, 'clicked');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyClicked, true);

  // The same text in a different account is a separate real decision.
  advance(200);
  assert.equal(accept({ pageId: 'page-b', seq: 1, prompts: [PROMPT] }, ACCOUNT_B, 7).accepted, true);
  assert.equal(center.beginChoose({ accountId: ACCOUNT_B, promptId: PROMPT.id, optionIndex: 1, expectedLabel: 'Option B' }).ok, true);
  const promptsBoth = listPrompts(center);
  assert.equal(promptsBoth.length, 2);
  assert.equal(promptsBoth.filter((item) => item.actionState === 'clicked').length, 1);
});

test('freshness is checked when a choice is claimed', () => {
  const { center, advance, accept } = harness();
  accept();
  advance(20_000);
  const result = center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 });
  assert.equal(result.ok, false);
  assert.match(result.error, /不够新/);
  assert.equal(center.hasAttempt(ACCOUNT_A, PROMPT.id), false);
});

test('local dismiss is scoped to this card lifecycle, refresh keeps it hidden, and a new page card with identical text is not hidden', () => {
  const { center, advance, accept } = harness();
  accept();
  assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: PROMPT.id }).ok, true);
  assert.equal(listPrompts(center).length, 0);
  assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: PROMPT.id }).alreadyDismissed, true, 'second dismiss is rejected');

  advance(300);
  accept({ seq: 2, prompts: [PROMPT], confirmations: [] });
  assert.equal(listPrompts(center).length, 0, 'same page/card rescan stays hidden');
  assert.equal(center.buildDismissedList(new Map())[0].prompts[0].stillPendingOnPage, true);

  const replacement = { ...PROMPT, id: 'c-new-dom-card-identical-text' };
  advance(300);
  accept({ seq: 3, prompts: [replacement], confirmations: [] });
  assert.deepEqual(listPrompts(center).map((prompt) => prompt.id), [replacement.id], 'new DOM card on the same page is visible even with same text/options');
  assert.equal(center.buildDismissedList(new Map())[0].prompts[0].id, PROMPT.id, 'old hidden card is not rewritten as the new card');

  assert.equal(center.restoreLocally(ACCOUNT_A, PROMPT.id).ok, true);
  assert.equal(center.buildDismissedList(new Map()).length, 0);
  assert.equal(listPrompts(center)[0].id, replacement.id);

  assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: replacement.id }).ok, true);
  center.detachAccount(ACCOUNT_A, 'window_closed');
  const reopenedCard = { ...PROMPT, id: 'c-reopened-page-card-identical-text' };
  advance(500);
  accept({ pageId: 'page-reopened', seq: 1, prompts: [reopenedCard], confirmations: [] }, ACCOUNT_A, 2);
  assert.deepEqual(listPrompts(center).map((prompt) => prompt.id), [reopenedCard.id], 'page lifecycle change drops the old hide and shows the new card');
  assert.equal(center.buildDismissedList(new Map()).length, 0, 'page-scoped hidden state is cleaned up on window close');
  assert.equal(center.restoreLocally(ACCOUNT_A, replacement.id).ok, false);
});

test('dismiss does not hide a new card in the same account and old attempt does not lock the new DOM card', () => {
  const { center, advance, accept } = harness();
  accept();
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' }).ok, true);
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });
  assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: PROMPT.id }).cannotWithdraw, true);

  const nextCard = { ...PROMPT, id: 'c-synthetic-new-dom-card' };
  advance(300);
  accept({ seq: 2, prompts: [PROMPT, nextCard], confirmations: [] });
  const listed = listPrompts(center);
  assert.equal(listed.find((prompt) => prompt.id === PROMPT.id).actionState, 'clicked');
  assert.equal(listed.find((prompt) => prompt.id === nextCard.id).actionState, undefined);
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: nextCard.id, optionIndex: 1, expectedLabel: 'Option B' }).ok, true);
});

test('page-scoped confirmation cannot arrive from a different sender or page with the same prompt text and option', () => {
  const { center, advance, accept } = harness();
  accept();
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' }).ok, true);
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });

  advance(300);
  // Same account and exactly the same prompt id/label/index, but another page
  // instance (popup/reopen) must not retire the original attempt.
  accept({
    pageId: 'other-page',
    seq: 1,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'selected', optionIndex: 0, optionLabel: 'Option A' }],
  }, ACCOUNT_A, 2);
  assert.equal(listPrompts(center)[0].actionState, 'clicked');
  assert.equal(listPrompts(center)[0].confirmationState, 'awaiting', 'other page evidence does not alter the original attempt');

  // Same sender but a changed page instance is still not the original page;
  // the rejected evidence must yield unconfirmed, not a lingering awaiting.
  advance(300);
  accept({
    pageId: 'page-1-reloaded',
    seq: 1,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'selected', optionIndex: 0, optionLabel: 'Option A' }],
  });
  assert.equal(listPrompts(center)[0].actionState, 'clicked');
  assert.equal(listPrompts(center)[0].confirmationState, 'unconfirmed');

  // Even if a sender claims a stable identity in payload, the receiver keeps
  // the page-scoped rule.
  advance(300);
  accept({
    pageId: 'page-1',
    seq: 2,
    prompts: [{ ...PROMPT, identity: 'stable' }],
    confirmations: [],
  });
  assert.equal(listPrompts(center)[0].identity, 'page');
});

test('partially disabled options keep stable indices and unavailable choices are not claimable', () => {
  const { center, accept } = harness();
  const partial = {
    ...PROMPT,
    options: [
      { label: 'Option A', available: false },
      { label: 'Option B', available: true },
    ],
  };
  accept({ prompts: [partial] });
  const listed = listPrompts(center)[0];
  assert.equal(listed.options[0].available, false);
  assert.equal(listed.options[1].available, true);
  const blocked = center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.unavailableOption, true);
  assert.equal(center.hasAttempt(ACCOUNT_A, PROMPT.id), false);
  const allowed = center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 1, expectedLabel: 'Option B' });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.attempt.optionIndex, 1);
  assert.equal(allowed.attempt.label, 'Option B');
});

test('approval cards never get local hide, and disappearance without observable success evidence stays unconfirmed', () => {
  const { center, advance, accept } = harness();
  const approval = {
    id: 'a-synthetic-approval',
    type: 'approval',
    title: 'Synthetic approval',
    options: [{ label: 'Allow' }, { label: 'Deny' }],
  };
  accept({ prompts: [approval] });
  const dismissed = center.dismissLocally({ accountId: ACCOUNT_A, promptId: approval.id });
  assert.equal(dismissed.ok, false);
  assert.match(dismissed.error, /授权/);
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: approval.id, optionIndex: 0, expectedLabel: 'Allow' }).ok, true);
  center.markChooseClicked(ACCOUNT_A, approval.id, { clickSeq: 1 });
  advance(300);
  accept({ seq: 2, prompts: [], confirmations: [] });
  const prompt = listPrompts(center)[0];
  assert.equal(prompt.type, 'approval');
  assert.equal(prompt.actionState, 'clicked');
  assert.equal(prompt.confirmationState, 'unconfirmed');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: approval.id, optionIndex: 0 }).alreadyClicked, true);
  assert.equal(center.buildDismissedList(new Map()).length, 0);
});

test('resolved and dismissed bookkeeping is bounded', () => {
  const { center, advance, accept } = harness();
  for (let index = 0; index < 510; index += 1) {
    const prompt = { ...PROMPT, id: `c-bounded-${index}`, title: `Bounded ${index}` };
    advance(10);
    accept({ seq: index + 1, prompts: [prompt] });
    assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: prompt.id }).ok, true);
  }
  assert.ok(center.stateSizes().dismissals <= 500, JSON.stringify(center.stateSizes()));
  assert.equal(center.unresolvedActions().length, 0);
});

test('a click with no confirmation switches to timed-out honest status after 15s, stays locked, and can still clear with later evidence', () => {
  const { center, advance, accept } = harness();
  accept();
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0, expectedLabel: 'Option A' }).ok, true);
  center.markChooseClicked(ACCOUNT_A, PROMPT.id, { clickSeq: 1 });
  advance(14_999);
  assert.equal(listPrompts(center)[0].confirmationState, 'awaiting');
  advance(2);
  let prompt = listPrompts(center)[0];
  assert.equal(prompt.actionState, 'clicked');
  assert.equal(prompt.confirmationState, 'unconfirmed');
  assert.equal(prompt.actionDetail, 'confirmation_timeout');
  assert.equal(prompt.actionLabel, 'Option A');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 1 }).alreadyClicked, true);
  assert.equal(center.dismissLocally({ accountId: ACCOUNT_A, promptId: PROMPT.id }).cannotWithdraw, true);

  // Even if the original card remains visible with no terminal evidence, it
  // stays in this timed-out state; there is no automatic hide or resend.
  advance(5_000);
  accept({ seq: 2, prompts: [PROMPT], confirmations: [] });
  prompt = listPrompts(center)[0];
  assert.equal(prompt.actionState, 'clicked');
  assert.equal(prompt.confirmationState, 'unconfirmed');
  assert.equal(prompt.actionDetail, 'confirmation_timeout');
  assert.equal(center.beginChoose({ accountId: ACCOUNT_A, promptId: PROMPT.id, optionIndex: 0 }).alreadyClicked, true);
  assert.equal(listPrompts(center).length, 1);

  advance(2_000);
  accept({
    seq: 3,
    prompts: [],
    confirmations: [{ promptId: PROMPT.id, state: 'completed', optionIndex: 0, optionLabel: 'Option A' }],
  });
  assert.equal(listPrompts(center).length, 0, 'later real evidence still clears the timed-out attempt');
});
