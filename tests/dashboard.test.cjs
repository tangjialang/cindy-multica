const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const file = path.join(__dirname, '../plugin/board/model.js');
const model = vm.runInNewContext(fs.readFileSync(file, 'utf8') + '\nBoardModel');
const today = '2025-03-10';
const task = (fields) => ({ identifier: 'EX-1', status: 'todo', category: 'unstarted',
  assignee: null, creator: null, blockers: 0, due: null, priority: 'none', ...fields });

test('personal scopes use the member identity and never match an absent identity', () => {
  const self = 'member/person';
  const mine = task({ assignee: self });
  const created = task({ creator: self, assignee: 'agent/person' });
  const unassigned = task({});
  const rows = [mine, created, unassigned];
  assert.equal(model.scoped(rows, 'personal', 'assigned', self)[0], mine);
  assert.equal(model.scoped(rows, 'personal', 'assigned', self).length, 1);
  assert.equal(model.scoped(rows, 'personal', 'created', self)[0], created);
  assert.equal(model.scoped(rows, 'personal', 'assigned', null).length, 0);
  assert.equal(model.scoped(rows, 'team', 'assigned', null).length, 3);
  assert.equal(model.initialScope(rows, self), 'assigned');
  assert.equal(model.initialScope([created, unassigned], self), 'created');
  assert.equal(model.initialScope([task({creator:self, category:'closed'})], self), 'assigned');
});

test('deadline and risk counts exclude terminal issues, including custom statuses', () => {
  const ended = task({ status: 'shipped', category: 'done', due: '2025-03-08', blockers: 2 });
  assert.equal(model.isOpen(ended), false);
  assert.equal(model.matches(ended, 'overdue', today), false);
  assert.equal(model.matches(ended, 'blocked', today), false);
  assert.equal(model.matches(task({status:'discarded', category:'closed'}), 'unassigned', today), false);
  assert.equal(model.matches(task({blockers:1}), 'blocked', today), true);
  assert.equal(model.matches(task({due:today}), 'today', today), true);
  assert.equal(model.matches(task({due:today}), 'overdue', today), false);
  assert.equal(model.matches(task({due:'2025-03-09'}), 'overdue', today), true);
  assert.equal(model.dateKey(new Date(2025, 2, 10, 0, 1)), today);
});

test('workload groups identities, including unassigned, and uses open issues only', () => {
  const a = task({assignee:'member/a'});
  const end = task({status:'done', category:'done', assignee:'agent/b'});
  const output = model.workload([a, a, end, task({})], {'member/a':'负责人'});
  assert.equal(output.length, 2);
  assert.equal(output[0].name, '负责人');
  assert.equal(output[0].count, 2);
  assert.equal(output[1].key, null);
  assert.equal(output[1].name, '未分配');
});

test('overdue and blocked items precede ordinary items; workspace status labels are preserved', () => {
  const overdue = task({identifier:'EX-3', due:'2025-03-09'});
  const blocked = task({identifier:'EX-2', status:'blocked'});
  const ordinary = task({identifier:'EX-1'});
  const sorted = model.sortIssues([ordinary, blocked, overdue], today);
  assert.equal(sorted[0], overdue);
  assert.equal(sorted[1], blocked);
  assert.equal(model.statusLabel(task({status:'custom', statusName:'待签收'})), '待签收');
});

test('unknown status remains visible but does not enter lifecycle statistics', () => {
  const unknown = task({status:'awaiting_customer', statusName:'等待客户', category:null});
  assert.equal(model.statusLabel(unknown), '等待客户');
  assert.equal(model.isOpen(unknown), false);
  assert.equal(model.isTerminal(unknown), false);
  assert.equal(model.matches(unknown, 'open', today), false);
  assert.equal(model.matches(unknown, 'finished', today), false);
});

test('explicit directory categories define lifecycle semantics for new status keys', () => {
  const waiting = task({status:'awaiting_customer', statusName:'等待客户', category:'started'});
  const closed = task({status:'released', statusName:'已发布', category:'resolved'});
  assert.equal(model.isOpen(waiting), true);
  assert.equal(model.isTerminal(closed), true);
  assert.equal(model.matches(closed, 'finished', today), true);
});

test('status category filters preserve unknown directory categories and search their raw labels', () => {
  const waiting = task({status:'awaiting_customer',statusName:'等待客户',category:'waiting'});
  const done = task({status:'released',statusName:'已发布',category:'resolved'});
  assert.equal(model.categoryOf(waiting),'waiting');
  assert.equal(model.matches(waiting,'category:waiting',today),true);
  assert.equal(model.matches(done,'category:waiting',today),false);
  assert.equal(model.matches(waiting,'category:unknown',today),false);
});
