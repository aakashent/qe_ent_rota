// Run with node --test tests/timed-cover.test.cjs from the repository root.
// No network, device APIs or real rota data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'on-call-dashboard', file), 'utf8');
const web = read('app.js'), widget = read('widget.js');
const block = source => source.slice(source.indexOf('// BEGIN timed cover'), source.indexOf('// END timed cover'));
const section = (source, from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};

// Run the real current-cover and handover functions without booting the DOM or Scriptable.
const app = new Function('config', 'records', `
  const dateIndexes = {};
  ${block(web)}
  ${section(web, 'function keyToDate', 'function monthStart')}
  ${section(web, 'function findOnDate', 'function dateLabel')}
  ${section(web, 'function safeText', 'function handoverWhen')}
  ${section(web, 'function missingRotaValue', 'function compactConsultantsHtml')}
  return { cover, findNextHandover, activeAssignments, namesHtml, compactCoverHtml };
`);
const phone = new Function(`
  ${block(widget)}
  ${section(widget,'const DAY_START', 'const family')}
  ${section(widget,'function text(', 'const colour =')}
  return { currentFor, fullCover };
`)();
const day = '2027-01-01', tomorrow = '2027-01-02';
const role = (value, label = 'Consultant') => ({ label, value });
const first = 'Alex A/ Blair B after 5pm';
const three = 'Alex A 8-12, Blair B 12- 5pm / Casey C After 5pm (LOCUM)';
const evening = '17:00 - 19:00 Alex A, then Blair B';
const check = 'Check rota entry';

function fixture(consultants, registrars = []) {
  const rows = [{ date: day, consultants, registrars }];
  const site = app({}, { QE: rows });
  const feed = { sites: { QE: { rows } } };
  const active = (minute, expected, field = 'consultant') => {
    const now = site.activeAssignments('QE', minute < 480 ? tomorrow : day, minute);
    const match = now.find(r => r.label.toLowerCase().startsWith(field));
    assert.equal(match.value, expected, 'web ' + minute);
    assert.equal(phone.currentFor(feed, 'QE', day, minute)[field], expected, 'widget ' + minute);
  };
  return { ...site, active, next: minute => site.findNextHandover('QE', { day, minute }) };
}

test('widget and website embed exactly the same parser', () => {
  assert.ok(block(web).includes('function createCoverParser'));
  assert.equal(block(web), block(widget));
});
test('suffix handover at 17:00, with overnight continuation', () => {
  const f = fixture([role(first)]);
  f.active(1019,'Alex A'); f.active(1020,'Blair B'); f.active(479,'Blair B');
  assert.equal(f.next(1019).changed[0].value,'Blair B');
});
test('two ranges followed by a qualified locum; keep known changes on last row', () => {
  const f = fixture([role(three)], [role('Other','Registrar')]);
  f.active(480,'Alex A'); f.active(719,'Alex A'); f.active(720,'Blair B');
  f.active(1019,'Blair B'); f.active(1020,'Casey C (LOCUM)'); f.active(0,'Casey C (LOCUM)');
  assert.equal(f.next(719).at.minute,720);
  assert.equal(f.next(720).at.minute,1020);
  assert.equal(f.next(720).changed[0].value,'Casey C (LOCUM)');
  assert.match(f.namesHtml(three), /12:00–17:00/);
  assert.ok(f.namesHtml(three).includes(three));
  assert.match(f.compactCoverHtml(three), /17:00–08:00/);
  assert.match(phone.fullCover(three), /Casey C \(LOCUM\)/);
});
test('evening entry does not claim earlier cover; role changes are independent', () => {
  const f = fixture([role(evening)],[role('Day Reg','Registrar day'),role('Night Reg','Registrar night')]);
  f.active(1019,check); f.active(1020,'Alex A'); f.active(1139,'Alex A'); f.active(1140,'Blair B');
  f.active(1020,'Night Reg','registrar');
  assert.equal(f.next(1020).at.minute,1140);
  assert.equal(f.next(1020).changed[0].label,'Consultant');
  assert.equal(f.next(1020).changed[0].value,'Blair B');
  assert.equal(f.next(1019).changed.length,2);
});
test('separate columns, midnight, and a timed change for a registrar', () => {
  const f = fixture([role('Day Name','Consultant day'),role(evening,'Consultant night')],
    [role('Day Reg','Registrar day'),role('Night Reg / from 01:30 Other Reg','Registrar night')]);
  f.active(1019,'Day Name'); f.active(1020,'Alex A'); f.active(1140,'Blair B');
  f.active(0,'Blair B'); f.active(89,'Night Reg','registrar'); f.active(90,'Other Reg','registrar');
  assert.equal(f.next(1140).at.day,tomorrow);
  assert.equal(f.next(1140).at.minute,90);
});
test('legacy syntax, qualifiers, punctuation, times and untimed entries', () => {
  for (const input of ['A / after 5pm B','A until 1700 / B','A / post 17.00 B','A / from 17:00 B','A until 17:00 / from 17:00 B','A before 5 PM / B','08:00–17:00 A; 17:00–08:00 B','A 08:00–17:00\nB 17:00–08:00','A / B after 5 pm']) {
    const f = fixture([role(input)]);
    f.active(1019,'A'); f.active(1020,'B');
  }
  fixture([role('Smith-Jones (LOCUM)')]).active(480,'Smith-Jones (LOCUM)');
  fixture([role('A / from 12:00 B / after 5pm C')]).active(720,'B');
  fixture([role('A / from 12:00 B / after 5pm C')]).active(1020,'C');
});
test('invalid or overlapping times are not guessed; uncovered minutes remain unknown', () => {
  for (const input of ['A until 15:00 / from 14:00 B','A / after 25:00 B','A / B after 5','A / B after 17:75','A / from 17:00 B / from 16:00 C','A / from 17:00 B / from 17:00 C','A 8-12','A 08:00-13:00, B 12:00-17:00','A until 17:00 / B after 16:00','A / B after 5pm / C','A / after 5pm']) {
    const f = fixture([role(input)]);
    f.active(600,check); f.active(1100,check);
    assert.ok(f.namesHtml(input).includes(input));
  }
  const f = fixture([role('A until 13:00 / from 14:00 B')]);
  f.active(779,'A'); f.active(780,check); f.active(839,check); f.active(840,'B');
  fixture([role('17:00 - 19:00 A')]).active(1140,check);
  assert.ok(!f.namesHtml('<img> / B after 5pm').includes('<img>'));
});
