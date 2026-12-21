import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCredentialsCsv,
  buildCredentialsFilename,
  buildCredentialsTxt,
  buildPrintableCardsHtml,
  escapeCsvField,
  formatConnectionString,
  generateClientPassword,
  generateLoginPreviewList,
  mapGroupNameServerError,
  validateGroupName,
} from '../src/utils/credentials.ts';

test('generateLoginPreviewList handles default and overflow auto-padding', () => {
  const list24 = generateLoginPreviewList({
    groupName: '0706',
    startNumber: 1,
    count: 24,
    padWidth: null,
    separator: '-',
  });
  assert.equal(list24.length, 24);
  assert.deepEqual(list24[0], { number: 1, login: '0706-01' });
  assert.deepEqual(list24[23], { number: 24, login: '0706-24' });

  const listOverflow = generateLoginPreviewList({
    groupName: '0706',
    startNumber: 98,
    count: 5,
    padWidth: null,
    separator: '-',
  });
  assert.deepEqual(
    listOverflow.map((x) => x.login),
    ['0706-098', '0706-099', '0706-100', '0706-101', '0706-102'],
  );
});

test('buildCredentialsCsv emits UTF-8 BOM, semicolon delimiter, and safe escaping', () => {
  const meta = {
    serverName: 'ЕГОР "SQL"; Server',
    host: '10.0.0.15',
    port: 27433,
    engine: 'mssql' as const,
  };
  const csv = buildCredentialsCsv(meta, [
    {
      groupName: '0706',
      number: 1,
      login: '0706-01',
      password: '=Abc!234;"x',
      note: 'Сменить пароль',
    },
  ]);

  assert.equal(csv.startsWith('\uFEFF'), true);
  assert.match(csv, /Группа;№;Логин;Пароль;СУБД;Сервер/);
  assert.equal(escapeCsvField('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(escapeCsvField('a;b"c'), '"a;b""c"');
  assert.match(csv, /10\.0\.0\.15,27433/);
  assert.match(csv, /"'=Abc!234;""x"/);
  assert.equal(formatConnectionString(meta), '10.0.0.15,27433');
  assert.equal(
    formatConnectionString({ ...meta, engine: 'postgres', port: 5432 }),
    '10.0.0.15:5432',
  );
});

test('buildCredentialsTxt and buildPrintableCardsHtml include server, port, login, and password safely', () => {
  const meta = {
    serverName: 'Lab <PG>',
    host: 'db.local',
    port: 5432,
    engine: 'postgres' as const,
  };
  const entries = [
    { groupName: 'IS-21', number: 1, login: 'IS-21-01', password: 'Pass<1>!Ab' },
  ];
  const txt = buildCredentialsTxt(meta, entries);
  assert.match(txt, /db\.local:5432/);
  assert.match(txt, /IS-21-01/);
  assert.match(txt, /Pass<1>!Ab/);

  const html = buildPrintableCardsHtml(meta, entries);
  assert.match(html, /Lab &lt;PG&gt;/);
  assert.match(html, /Pass&lt;1&gt;!Ab/);
  assert.match(html, /IS-21-01/);
});

test('generateClientPassword meets complexity and readability rules', () => {
  for (let i = 0; i < 20; i++) {
    const pw = generateClientPassword(12);
    assert.equal(pw.length, 12);
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /[0-9]/);
    assert.match(pw, /[!#$%*_]/);
    assert.doesNotMatch(pw, /[0Oo1lI]/);
    assert.doesNotMatch(pw, /^[=+\-@]/);
  }
});

test('validateGroupName accepts dotted academic groups and rejects unsafe values', () => {
  assert.equal(validateGroupName('0706'), null);
  assert.equal(validateGroupName('IS-21'), null);
  assert.equal(validateGroupName('ИСП-21'), null);
  assert.equal(validateGroupName('24.101'), null);
  assert.equal(validateGroupName('24.101-01'), null);
  assert.equal(validateGroupName('24.101_a'), null);

  assert.equal(validateGroupName(''), 'empty');
  assert.equal(validateGroupName('   '), 'empty');
  assert.equal(validateGroupName('a'.repeat(65)), 'tooLong');
  assert.equal(validateGroupName('bad\0name'), 'nulByte');
  assert.equal(validateGroupName('.hidden'), 'leadingDotOrHyphen');
  assert.equal(validateGroupName('-leading'), 'leadingDotOrHyphen');
  assert.equal(validateGroupName('24..101'), 'doubleDot');
  assert.equal(validateGroupName('../evil'), 'leadingDotOrHyphen');
  assert.equal(validateGroupName('a../b'), 'doubleDot');
  assert.equal(validateGroupName('bad name'), 'invalidChars');
  assert.equal(validateGroupName('grp;DROP'), 'invalidChars');
  assert.equal(validateGroupName('24/101'), 'invalidChars');
  assert.equal(validateGroupName('24\\101'), 'invalidChars');

  const dottedPreview = generateLoginPreviewList({
    groupName: '24.101',
    startNumber: 1,
    count: 4,
    padWidth: null,
    separator: '-',
  });
  assert.deepEqual(
    dottedPreview.map((x) => x.login),
    ['24.101-01', '24.101-02', '24.101-03', '24.101-04'],
  );

  assert.equal(
    mapGroupNameServerError("Group name must not contain '..'"),
    'doubleDot',
  );
  assert.equal(
    mapGroupNameServerError("Group name must not start with '.' or '-'"),
    'leadingDotOrHyphen',
  );
  assert.equal(
    mapGroupNameServerError("Group name may only contain letters, digits, '_', '-', and '.'"),
    'invalidChars',
  );
  assert.equal(mapGroupNameServerError('Some unrelated error'), null);
});

test('buildCredentialsFilename preserves single dots and sanitizes unsafe stems', () => {
  assert.match(
    buildCredentialsFilename('24.101', 'csv'),
    /^credentials_24\.101_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
  assert.match(
    buildCredentialsFilename('24.101-01', 'txt'),
    /^credentials_24\.101-01_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.txt$/,
  );
  assert.match(
    buildCredentialsFilename('24..101', 'csv'),
    /^credentials_24_101_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
  assert.match(
    buildCredentialsFilename('../evil', 'csv'),
    /^credentials_evil_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
  assert.match(
    buildCredentialsFilename('..\\evil', 'txt'),
    /^credentials_evil_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.txt$/,
  );
  assert.match(
    buildCredentialsFilename('.hidden', 'csv'),
    /^credentials_hidden_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
  assert.match(
    buildCredentialsFilename('../..', 'csv'),
    /^credentials_group_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
  assert.match(
    buildCredentialsFilename('ИСП-21', 'csv'),
    /^credentials_ИСП-21_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/,
  );
});
