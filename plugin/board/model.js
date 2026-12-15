const BoardModel = (() => {
  const statuses = { backlog: '待规划', todo: '待办', in_progress: '进行中', in_review: '待评审',
    blocked: '受阻', done: '已完成', cancelled: '已取消', canceled: '已取消', closed: '已关闭' };
  const priorities = { urgent: '紧急', high: '高', medium: '中', low: '低', none: '未设置' };
  const filters = { open: '全部未完成', overdue: '已逾期', blocked: '受阻', review: '待评审',
    unassigned: '未分配', today: '今天到期', working: '进行中', finished: '已结束', all: '全部状态' };

  function dateKey(date = new Date()) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')].join('-');
  }

  function statusLabel(issue) {
    return issue.statusName && issue.statusName !== issue.status ? issue.statusName : statuses[issue.status] || issue.status;
  }

  function isOpen(issue) {
    const terminal = ['done', 'completed', 'closed', 'cancelled', 'canceled'];
    return !terminal.includes(issue.category) && !terminal.includes(issue.status);
  }

  function matches(issue, filter, today) {
    if (filter === 'all') return true;
    if (filter === 'finished') return !isOpen(issue);
    if (!isOpen(issue)) return false;
    switch (filter) {
      case 'open': return true;
      case 'overdue': return Boolean(issue.due && issue.due < today);
      case 'today': return issue.due === today;
      case 'blocked': return issue.status === 'blocked' || issue.category === 'blocked' || issue.blockers > 0;
      case 'review': return issue.status === 'in_review' || issue.category === 'in_review';
      case 'unassigned': return !issue.assignee;
      case 'working': return issue.status === 'in_progress' || issue.category === 'in_progress' ||
        (issue.category === 'started' && !matches(issue, 'blocked', today) && !matches(issue, 'review', today));
      default: return false;
    }
  }

  function urgency(issue, today) {
    if (!isOpen(issue)) return 7;
    if (matches(issue, 'overdue', today)) return 0;
    if (matches(issue, 'blocked', today)) return 1;
    if (issue.due === today) return 2;
    if (issue.priority === 'urgent') return 3;
    if (issue.priority === 'high') return 4;
    if (matches(issue, 'review', today)) return 5;
    return 6;
  }

  const issueNumbers = new Intl.Collator('zh-CN', {numeric:true});
  function sortIssues(rows, today) {
    return [...rows].sort((a, b) => urgency(a, today) - urgency(b, today) ||
      (a.due || '9999').localeCompare(b.due || '9999') ||
      issueNumbers.compare(a.identifier, b.identifier));
  }

  function scoped(rows, role, personal, self) {
    if (role === 'team') return rows;
    if (!self) return [];
    return rows.filter((row) => (personal === 'created' ? row.creator : row.assignee) === self);
  }

  function initialScope(rows, self) {
    if (self && !rows.some((row) => row.assignee === self && isOpen(row)) &&
        rows.some((row) => row.creator === self && isOpen(row))) return 'created';
    return 'assigned';
  }

  function actorName(key, names) {
    if (!key) return '未分配';
    if (names[key]) return names[key];
    const [type, id] = key.split('/');
    return ({ member: '成员', agent: 'Agent', squad: '小队' }[type] || '负责人') + ' · ' + id.slice(0, 8);
  }

  function workload(rows, names) {
    const counts = new Map();
    for (const issue of rows.filter(isOpen)) counts.set(issue.assignee, (counts.get(issue.assignee) || 0) + 1);
    return [...counts].map(([key, count]) => ({ key, count, name: actorName(key, names) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
  }

  return { dateKey, statusLabel, priorities, filters, isOpen, matches, sortIssues, scoped, initialScope, actorName, workload };
})();
