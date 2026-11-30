'use strict';

const fs = require('fs');
const vm = require('vm');
const html = fs.readFileSync('news.html', 'utf8');
const scripts = Array.from(html.matchAll(/<script([^>]*)>([\\s\\S]*?)<\\/script>/gi));
let checked = 0;
for (const match of scripts) {
  if (/\\bsrc\\s*=/.test(match[1])) continue;
  const source = match[2].trim();
  if (!source) continue;
  new vm.Script(source, { filename: 'news.html:inline-script-' + (++checked) });
}
if (!checked) throw new Error('No inline News page scripts were checked.');
console.log('News page inline JavaScript syntax passed (' + checked + ' scripts).');
