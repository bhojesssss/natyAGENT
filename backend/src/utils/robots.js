// Minimal robots.txt evaluation: picks the group for our user-agent token
// (falling back to "*") and applies the longest matching Allow/Disallow rule.

function parseGroups(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && current) {
      current.rules.push({ allow: field === 'allow', path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function ruleRegex(path) {
  const escaped = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const anchoredEnd = escaped.endsWith('\\$') ? `${escaped.slice(0, -2)}$` : escaped;
  return new RegExp(`^${anchoredEnd}`);
}

export function robotsAllows(robotsText, userAgentToken, path) {
  const groups = parseGroups(robotsText ?? '');
  const token = userAgentToken.toLowerCase();
  const group =
    groups.find((g) => g.agents.some((agent) => agent !== '*' && token.includes(agent))) ??
    groups.find((g) => g.agents.includes('*'));
  if (!group) return true;

  let best = null;
  for (const rule of group.rules) {
    if (!rule.path) continue;
    if (!ruleRegex(rule.path).test(path)) continue;
    const length = rule.path.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { length, allow: rule.allow };
  }
  return best ? best.allow : true;
}
