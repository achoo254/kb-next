/** What robots.txt lets a search engine fetch, by Google's rule: the longest matching path wins, Allow on a tie. */
export function robotsAllows(robots: string, path: string): boolean {
  let best = { length: -1, allow: true };
  for (const line of robots.split('\n')) {
    const match = /^(Allow|Disallow):\s*(\S+)\s*$/i.exec(line);
    const rule = match?.[2];
    if (!rule || !path.startsWith(rule)) continue;
    const allow = match[1]?.toLowerCase() === 'allow';
    if (rule.length > best.length || (rule.length === best.length && allow)) best = { length: rule.length, allow };
  }
  return best.allow;
}
