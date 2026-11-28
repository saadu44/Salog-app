'use strict';
// REAL executed regression test for loadPage() + GET/POST /api/pages/:id/team in functions/index.js -
// the core authorization logic of task #164's page-team-privacy fix: adminIds/editorIds moved off the
// publicly-readable pages/{pageId} document into a private pages/{pageId}/team/roster document (see
// the big comment on pageRole/pageTeamRef in index.js and the matching block in firestore.rules).
// This covers role gating (OWNER/ADMIN/EDITOR/none), add/remove/setrole, the 3-admin/5-editor caps
// enforced inside a transaction, the anti-escalation rule that an ADMIN may only touch EDITORS (never
// another ADMIN - only the OWNER can), and that the cap genuinely holds under a real concurrent race,
// not just when checked and written one step at a time.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/pageTeamRouteModule.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildPageTeamRouteModule, teamReq, makeRes } = require('../support/pageTeamRouteModule');

// dave owns the page; alice is its one admin; erin is its one editor.
const baseSeed = () => ({
  'pages/p1': { ownerId: 'dave', name: 'Tomato Farm Shop' },
  'pages/p1/team/roster': { adminIds: ['alice'], editorIds: ['erin'] },
  'usernames/newguy': { uid: 'newguy' },
  'usernames/alice': { uid: 'alice' },
  'usernames/erin': { uid: 'erin' },
  'users/newguy': { displayName: 'New Guy', username: 'newguy' },
  'users/alice': { displayName: 'Alice', username: 'alice' },
  'users/erin': { displayName: 'Erin', username: 'erin' },
});

describe('GET /api/pages/:id/team', () => {
  it('TEAM-1: the owner sees their own role and the full member list, with names resolved', async () => {
    const { get, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await get(teamReq('dave', 'p1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.role, 'OWNER');
    assert.deepEqual(res._body.members.sort((a, b) => a.uid.localeCompare(b.uid)), [
      { uid: 'alice', role: 'ADMIN', name: 'Alice', username: 'alice' },
      { uid: 'erin', role: 'EDITOR', name: 'Erin', username: 'erin' },
    ]);
  });

  it('TEAM-2: an admin also sees the full member list (not just their own entry)', async () => {
    const { get } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await get(teamReq('alice', 'p1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.role, 'ADMIN');
    assert.strictEqual(res._body.members.length, 2);
  });

  it('TEAM-3: an editor sees their own role but NOT the member list (narrower than OWNER/ADMIN by design)', async () => {
    const { get } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await get(teamReq('erin', 'p1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.role, 'EDITOR');
    assert.deepEqual(res._body.members, []);
  });

  it('TEAM-4: a total stranger gets an empty role and no member list - never an error that would leak whether they are close', async () => {
    const { get } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await get(teamReq('mallory', 'p1'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.role, '');
    assert.deepEqual(res._body.members, []);
  });

  it('TEAM-5: a non-existent page is a 404', async () => {
    const { get } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await get(teamReq('dave', 'ghost'), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('TEAM-6: a page with no team document at all yet (brand new - see /api/pages/create) still works, team defaults to empty', async () => {
    const { get } = buildPageTeamRouteModule({ 'pages/p2': { ownerId: 'dave' } });
    const res = makeRes();
    await get(teamReq('dave', 'p2'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.role, 'OWNER');
    assert.deepEqual(res._body.members, []);
  });
});

describe('POST /api/pages/:id/team - gating', () => {
  it('TEAM-7: a total stranger cannot change the team at all', async () => {
    const { post } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('mallory', 'p1', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });

  it('TEAM-8: an editor cannot change the team either - only OWNER/ADMIN reach any team-change action', async () => {
    const { post } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('erin', 'p1', { action: 'remove', uid: 'alice' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });
});

describe('POST /api/pages/:id/team - add', () => {
  it('TEAM-9: the owner adds a new editor by username - written to the roster, audited, and the new editor is notified', async () => {
    const { post, db, audits, notifications } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds.slice().sort(), ['erin', 'newguy']);
    assert.ok(audits().some((a) => a.action === 'TEAM_ADD' && a.actorId === 'dave'), 'expected a TEAM_ADD audit entry');
    assert.ok(notifications.some((n) => n.uid === 'newguy'), 'expected the new editor to be notified');
  });

  it('TEAM-10: the owner can add a new ADMIN by username', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.adminIds.slice().sort(), ['alice', 'newguy']);
  });

  it('TEAM-11: an admin cannot add a new ADMIN - only the owner can grow the admin tier', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('alice', 'p1', { action: 'add', username: 'newguy', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.ok(!roster.adminIds.includes('newguy'));
  });

  it('TEAM-12: an admin CAN add a new EDITOR', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('alice', 'p1', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.ok(roster.editorIds.includes('newguy'));
  });

  it('TEAM-13: adding an unknown @username is a 404, nothing written', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'nosuchperson', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster, { adminIds: ['alice'], editorIds: ['erin'] });
  });

  it("TEAM-14: adding the page's own owner is rejected - they are already OWNER, never a team-array entry", async () => {
    const { post } = buildPageTeamRouteModule({
      'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: [], editorIds: [] },
      'usernames/dave': { uid: 'dave' },
    });
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'dave', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
  });

  it('TEAM-15: adding someone already on the team is rejected rather than silently duplicated', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'erin', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, ['erin']);
  });

  it('TEAM-16: a page already at 3 admins cannot take a 4th', async () => {
    const seed = { 'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: ['a1', 'a2', 'a3'], editorIds: [] }, 'usernames/newguy': { uid: 'newguy' } };
    const { post, db } = buildPageTeamRouteModule(seed);
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.match(res._body.error, /up to 3 admins/);
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.strictEqual(roster.adminIds.length, 3);
  });

  it('TEAM-17: a page already at 5 editors cannot take a 6th', async () => {
    const seed = { 'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: [], editorIds: ['e1', 'e2', 'e3', 'e4', 'e5'] }, 'usernames/newguy': { uid: 'newguy' } };
    const { post, db } = buildPageTeamRouteModule(seed);
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.match(res._body.error, /up to 5 editors/);
  });

  it('TEAM-18: adding to a brand-new page with no roster document at all creates it rather than throwing', async () => {
    const { post, db } = buildPageTeamRouteModule({ 'pages/p2': { ownerId: 'dave' }, 'usernames/newguy': { uid: 'newguy' } });
    const res = makeRes();
    await post(teamReq('dave', 'p2', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p2/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, ['newguy']);
  });
});

describe('POST /api/pages/:id/team - remove', () => {
  it('TEAM-19: the owner removes an editor', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'remove', uid: 'erin' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, []);
  });

  it('TEAM-20: the owner removes an admin', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'remove', uid: 'alice' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.adminIds, []);
  });

  it('TEAM-21: an admin can remove an editor', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('alice', 'p1', { action: 'remove', uid: 'erin' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, []);
  });

  it('TEAM-22: an admin CANNOT remove another admin - anti-escalation, only the owner can touch an admin', async () => {
    const seed = { 'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: ['alice', 'bob'], editorIds: [] } };
    const { post, db } = buildPageTeamRouteModule(seed);
    const res = makeRes();
    await post(teamReq('alice', 'p1', { action: 'remove', uid: 'bob' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.ok(roster.adminIds.includes('bob'), 'bob must still be on the team');
  });

  it('TEAM-23: removing someone who is not actually on the team is a 404, not a silent success', async () => {
    const { post } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'remove', uid: 'mallory' }), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });
});

describe('POST /api/pages/:id/team - setrole', () => {
  it('TEAM-24: the owner promotes an editor to admin - moved between arrays atomically', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'setrole', uid: 'erin', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.adminIds.slice().sort(), ['alice', 'erin']);
    assert.deepEqual(roster.editorIds, []);
  });

  it('TEAM-25: the owner demotes an admin to editor', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'setrole', uid: 'alice', role: 'EDITOR' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.adminIds, []);
    assert.deepEqual(roster.editorIds.slice().sort(), ['alice', 'erin']);
  });

  it('TEAM-26: an admin cannot change ANY role, even an editor\'s - setrole is owner-only regardless of the anti-escalation check', async () => {
    const { post, db } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('alice', 'p1', { action: 'setrole', uid: 'erin', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.match(res._body.error, /Only the owner can change roles/);
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, ['erin'], 'erin must still be a plain editor');
  });

  it('TEAM-27: setting someone to the role they already have is a harmless no-op - no write, no audit entry', async () => {
    const { post, db, audits } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'setrole', uid: 'alice', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.adminIds, ['alice']);
    assert.ok(!audits().some((a) => a.action === 'TEAM_ROLE'), 'a same-role no-op must not be logged as a change');
  });

  it('TEAM-28: promoting into a full admin tier (already 3) is rejected, same cap as adding', async () => {
    const seed = { 'pages/p1': { ownerId: 'dave' }, 'pages/p1/team/roster': { adminIds: ['a1', 'a2', 'a3'], editorIds: ['erin'] } };
    const { post, db } = buildPageTeamRouteModule(seed);
    const res = makeRes();
    await post(teamReq('dave', 'p1', { action: 'setrole', uid: 'erin', role: 'ADMIN' }), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.match(res._body.error, /up to 3 admins/);
    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.deepEqual(roster.editorIds, ['erin'], 'erin must stay an editor - the promotion never happened');
  });
});

describe('POST /api/pages/:id/team - the cap under a real race', () => {
  it('TEAM-29: two "simultaneous" add-as-admin calls with exactly one free admin slot - one succeeds, the other genuinely re-checks the cap against the fresh state and is rejected (not a silent double-grant past the cap)', async () => {
    const seed = {
      'pages/p1': { ownerId: 'dave' },
      'pages/p1/team/roster': { adminIds: ['a1', 'a2'], editorIds: [] },   // exactly one free admin slot
      'usernames/newguy1': { uid: 'newguy1' },
      'usernames/newguy2': { uid: 'newguy2' },
    };
    const { post, db } = buildPageTeamRouteModule(seed);

    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    let rosterReads = 0;
    db.onRead = async (path) => {
      if (path !== 'pages/p1/team/roster') return;
      rosterReads++;
      if (rosterReads === 1) await gate;   // pause call A right after it captures its (stale-to-be) snapshot
    };

    const resA = makeRes();
    const callA = post(teamReq('dave', 'p1', { action: 'add', username: 'newguy1', role: 'ADMIN' }), resA);
    await new Promise((resolve) => setImmediate(resolve));   // let call A run up to the pause point

    const resB = makeRes();
    await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy2', role: 'ADMIN' }), resB);   // runs to completion first, while A is paused

    releaseFirst();
    await callA;

    const outcomes = [resA._status, resB._status].sort();
    assert.deepEqual(outcomes, [200, 400], `expected exactly one success and one cap rejection, got A=${resA._status} B=${resB._status} (bodies: ${JSON.stringify(resA._body)} / ${JSON.stringify(resB._body)})`);
    const failed = resA._status === 400 ? resA : resB;
    assert.match(failed._body.error, /up to 3 admins/);

    const roster = (await db.doc('pages/p1/team/roster').get()).data();
    assert.strictEqual(roster.adminIds.length, 3, 'the cap must hold exactly at 3, never 4, even under a genuine race');
  });
});

// 28 November 2026. A person is put on a team by their @username, without being asked - and only the
// owner (or, for an editor, an admin) could take them off again.
describe('POST /api/pages/:id/team - leaving, and blocks', () => {
  it('TEAM-30: an editor takes themselves off the team; the owner is told, and it is recorded as leaving', async () => {
    const { post, db, notifications, audits } = buildPageTeamRouteModule(baseSeed());
    const res = makeRes();
    await post(teamReq('erin', 'p1', { action: 'remove', uid: 'erin' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepEqual((await db.doc('pages/p1/team/roster').get()).data(), { adminIds: ['alice'], editorIds: [] });
    assert.deepEqual(notifications.map((n) => [n.uid, n.title]), [['dave', 'Someone left your page team']]);
    assert.deepEqual(audits().map((a) => [a.action, a.detail]), [['TEAM_LEAVE', 'erin']]);
  });

  it('TEAM-31: an admin can leave too - and still cannot remove ANOTHER admin, nor can an editor remove anyone else', async () => {
    const seed = baseSeed(); seed['pages/p1/team/roster'] = { adminIds: ['alice', 'bob'], editorIds: ['erin'] };
    const { post, db } = buildPageTeamRouteModule(seed);
    const other = makeRes(); await post(teamReq('alice', 'p1', { action: 'remove', uid: 'bob' }), other);
    assert.strictEqual(other._status, 403, JSON.stringify(other._body));
    const ed = makeRes(); await post(teamReq('erin', 'p1', { action: 'remove', uid: 'alice' }), ed);
    assert.strictEqual(ed._status, 403, JSON.stringify(ed._body));
    const edRole = makeRes(); await post(teamReq('erin', 'p1', { action: 'setrole', uid: 'erin', role: 'ADMIN' }), edRole);
    assert.strictEqual(edRole._status, 403, 'leaving is the one thing a member may do to themselves');
    const self = makeRes(); await post(teamReq('alice', 'p1', { action: 'remove', uid: 'alice' }), self);
    assert.strictEqual(self._status, 200, JSON.stringify(self._body));
    assert.deepEqual((await db.doc('pages/p1/team/roster').get()).data(), { adminIds: ['bob'], editorIds: ['erin'] });
    // someone not on the team "leaving" changes nothing
    const stranger = makeRes(); await post(teamReq('mallory', 'p1', { action: 'remove', uid: 'mallory' }), stranger);
    assert.strictEqual(stranger._status, 403);
  });

  it('TEAM-32: nobody is added to a team across a block, in either direction - and the answer does not say which', async () => {
    for (const blocks of [{ 'users/newguy/private/blocks': { ids: ['dave'] } }, { 'users/dave/private/blocks': { ids: ['newguy'] } }]) {
      const { post, db } = buildPageTeamRouteModule(Object.assign(baseSeed(), blocks));
      const res = makeRes();
      await post(teamReq('dave', 'p1', { action: 'add', username: 'newguy', role: 'EDITOR' }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.strictEqual(res._body.error, 'This person cannot be added to the team.');
      assert.deepEqual((await db.doc('pages/p1/team/roster').get()).data().editorIds, ['erin']);
    }
  });
});
