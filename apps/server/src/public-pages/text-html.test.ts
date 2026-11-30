import { describe, expect, it } from 'vitest';
import { plainDescription, textHtml } from './text-html';

const NONE = new Map<string, string>();

describe('textHtml', () => {
  it('keeps raw HTML as text and refuses script addresses', () => {
    const html = textHtml('<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](data:text/html,x) [c](https://x.test "\\"onmouseover=alert(1)")', NONE);
    expect(html).not.toMatch(/<script|<img|href="(javascript|data):|"\s*onmouseover/i);
    expect(html).toContain('&lt;script&gt;');
  });

  it('marks links out of the site as users\' own, not links inside it', () => {
    const html = textHtml('[out](https://x.test) [also out](//x.test) [in](/s/linux)', NONE);
    expect(html).toContain('<a href="https://x.test" rel="ugc nofollow noopener">');
    expect(html).toContain('<a href="//x.test" rel="ugc nofollow noopener">');
    expect(html).toContain('<a href="/s/linux">in</a>');
  });

  it('links only the wikilinks it is given, shows image descriptions as text, and drops callout markers', () => {
    const html = textHtml('> [!TLDR]\n> short\n\n[[DHCP|the lease]] [[Secret]] `[[DHCP]]` ![<b>map</b>](https://x.test/a.png)', new Map([['dhcp', 'id-1']]));
    expect(html).toContain('<a href="/d/id-1">the lease</a> Secret <code>[[DHCP]]</code>');
    expect(html).not.toMatch(/\[!TLDR\]|<img|<b>/);
  });
});

describe('plainDescription', () => {
  it('is one plain line, cut at a word', () => {
    expect(plainDescription('> [!TLDR]\n> - Use `lsblk` **first**.')).toBe('Use lsblk first.');
    const long = plainDescription('word '.repeat(80));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long).toMatch(/word…$/);
    expect(plainDescription('')).toBe('');
  });
});
