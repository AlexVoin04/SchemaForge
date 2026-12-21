import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CARDINALITY_ATTACH_OFFSET,
  computeCardinalityGeometry,
  getOutwardVector,
  isCardinalityStrictlyOutside,
  type CardinalityDirection,
  type CardinalityKind,
} from '../src/components/erd/erdCardinality.ts';
import {
  parseMssqlShowPlanXml,
  parsePgExplainJson,
  SHOWPLAN_NS,
} from '../src/utils/executionPlanParser.ts';
import {
  buildDefaultSqlFileName,
  decodeSqlBytes,
} from '../src/utils/sqlFileUtils.ts';
import {
  containsDatabaseDdl,
  getAccessibleDatabasesForConnection,
} from '../src/utils/sqlHelpers.ts';

/**
 * Lightweight namespace-aware DOMParser test adapter for Node.js so we test the
 * exact DOMParser code path (`getElementsByTagNameNS(SHOWPLAN_NS, ...)`, `localName`,
 * `children`, `getAttribute`) without extra npm dependencies.
 */
interface MockXmlNode {
  localName: string;
  tagName: string;
  namespaceURI: string | null;
  nodeType: number;
  attributes: Record<string, string>;
  children: MockXmlNode[];
  getAttribute(name: string): string | null;
  getElementsByTagNameNS(ns: string, localName: string): MockXmlNode[];
  getElementsByTagName(name: string): MockXmlNode[];
}

function unescapeXml(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function createMockElement(
  tagName: string,
  attributes: Record<string, string>,
  inheritedNs: string | null,
): MockXmlNode {
  const colonIdx = tagName.indexOf(':');
  const localName = colonIdx >= 0 ? tagName.slice(colonIdx + 1) : tagName;
  const namespaceURI = attributes.xmlns ?? inheritedNs;
  const node: MockXmlNode = {
    localName,
    tagName,
    namespaceURI,
    nodeType: 1,
    attributes,
    children: [],
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attributes, name)
        ? this.attributes[name]
        : null;
    },
    getElementsByTagNameNS(ns: string, targetLocal: string) {
      const matches: MockXmlNode[] = [];
      const walk = (cur: MockXmlNode) => {
        for (const ch of cur.children) {
          if (
            (ns === '*' || ch.namespaceURI === ns) &&
            (targetLocal === '*' || ch.localName === targetLocal)
          ) {
            matches.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return matches;
    },
    getElementsByTagName(name: string) {
      const matches: MockXmlNode[] = [];
      const walk = (cur: MockXmlNode) => {
        for (const ch of cur.children) {
          if (ch.tagName === name || ch.localName === name) {
            matches.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return matches;
    },
  };
  return node;
}

function createTestDomParser() {
  return {
    parseFromString(xml: string, _mime: string) {
      const cleaned = xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
      const rootWrapper = createMockElement('#document', {}, null);
      const stack: MockXmlNode[] = [rootWrapper];
      const tagRegex = /<(\/?)([A-Za-z_][A-Za-z0-9_:-]*)([^>]*?)(\/?)>/g;
      let match: RegExpExecArray | null;

      while ((match = tagRegex.exec(cleaned)) !== null) {
        const isClosing = match[1] === '/';
        const tagName = match[2];
        const attrChunk = match[3] ?? '';
        const isSelfClosing = match[4] === '/';

        if (isClosing) {
          if (stack.length > 1) stack.pop();
          continue;
        }

        const attrs: Record<string, string> = {};
        const attrRegex = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*"([^"]*)"/g;
        let aMatch: RegExpExecArray | null;
        while ((aMatch = attrRegex.exec(attrChunk)) !== null) {
          attrs[aMatch[1]] = unescapeXml(aMatch[2]);
        }

        const parent = stack[stack.length - 1];
        const el = createMockElement(tagName, attrs, parent.namespaceURI);
        parent.children.push(el);
        if (!isSelfClosing) {
          stack.push(el);
        }
      }

      return {
        ...rootWrapper,
        documentElement: rootWrapper.children[0] ?? null,
      };
    },
  };
}

// ============================================================================
// 1. ShowPlanXML parser tests (SELECT with nested <RelOp> + DDL without <RelOp>)
// ============================================================================

test('parseMssqlShowPlanXml parses nested SELECT RelOp tree with runtime counters and warnings', () => {
  const xml = `<?xml version="1.0" encoding="utf-16"?>
  <ShowPlanXML xmlns="${SHOWPLAN_NS}" Version="1.539" Build="16.0.1000.6">
    <BatchSequence>
      <Batch>
        <Statements>
          <StmtSimple StatementId="1" StatementType="SELECT" StatementText="SELECT o.Id, c.Name FROM dbo.Orders o JOIN dbo.Customers c ON c.Id = o.CustomerId" StatementSubTreeCost="0.045" StatementEstRows="120">
            <QueryPlan>
              <MissingIndexes>
                <MissingIndexGroup Impact="72.4">
                  <MissingIndex Database="[ShopDB]" Schema="[dbo]" Table="[Orders]">
                    <ColumnGroup Usage="EQUALITY">
                      <Column Name="[CustomerId]" />
                    </ColumnGroup>
                  </MissingIndex>
                </MissingIndexGroup>
              </MissingIndexes>
              <RelOp NodeId="0" PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="120" EstimatedTotalSubtreeCost="0.045" EstimateIO="0" EstimateCPU="0.0005">
                <OutputList>
                  <ColumnReference Table="[Orders]" Column="Id" />
                  <ColumnReference Table="[Customers]" Column="Name" />
                </OutputList>
                <RunTimeInformation>
                  <RunTimeCountersPerThread Thread="1" ActualRows="150" ActualExecutions="1" ActualElapsedms="12" />
                </RunTimeInformation>
                <NestedLoops>
                  <RelOp NodeId="1" PhysicalOp="Table Scan" LogicalOp="Table Scan" EstimateRows="5" EstimatedTotalSubtreeCost="0.030" EstimateIO="0.025" EstimateCPU="0.005">
                    <Warnings>
                      <SpillToTempDb SpillLevel="1" />
                    </Warnings>
                    <RunTimeInformation>
                      <RunTimeCountersPerThread Thread="1" ActualRows="300" ActualExecutions="1" ActualElapsedms="8" />
                      <RunTimeCountersPerThread Thread="2" ActualRows="200" ActualExecutions="1" ActualElapsedms="10" />
                    </RunTimeInformation>
                    <TableScan>
                      <Object Database="[ShopDB]" Schema="[dbo]" Table="[Orders]" />
                    </TableScan>
                  </RelOp>
                  <RelOp NodeId="2" PhysicalOp="Clustered Index Seek" LogicalOp="Clustered Index Seek" EstimateRows="1" EstimatedTotalSubtreeCost="0.010" EstimateIO="0.003" EstimateCPU="0.0001">
                    <RunTimeInformation>
                      <RunTimeCountersPerThread Thread="1" ActualRows="150" ActualExecutions="150" ActualElapsedms="4" />
                    </RunTimeInformation>
                    <IndexScan>
                      <Object Database="[ShopDB]" Schema="[dbo]" Table="[Customers]" Index="[PK_Customers]" />
                      <SeekPredicates>
                        <ScalarOperator ScalarString="[dbo].[Customers].[Id] = [dbo].[Orders].[CustomerId]" />
                      </SeekPredicates>
                    </IndexScan>
                  </RelOp>
                </NestedLoops>
              </RelOp>
            </QueryPlan>
          </StmtSimple>
        </Statements>
      </Batch>
    </BatchSequence>
  </ShowPlanXML>`;

  const plan = parseMssqlShowPlanXml(xml, createTestDomParser);
  assert.equal(plan.parseError, undefined);
  assert.equal(plan.engine, 'mssql');
  assert.equal(plan.isActual, true);
  assert.equal(plan.statements.length, 1);

  const stmt = plan.statements[0];
  assert.equal(stmt.isDdl, false);
  assert.equal(stmt.statementType, 'SELECT');
  assert.equal(stmt.missingIndexes.length, 1);
  assert.match(stmt.missingIndexes[0], /dbo\.Orders/);
  assert.equal(stmt.rootNodes.length, 1);

  const root = stmt.rootNodes[0];
  assert.equal(root.nodeId, 0);
  assert.equal(root.physicalOp, 'Nested Loops');
  assert.equal(root.logicalOp, 'Inner Join');
  assert.equal(root.actualRows, 150);
  assert.equal(root.actualElapsedMs, 12);
  assert.equal(root.children.length, 2);

  // Child 1: Table Scan with multi-thread actual rows (300 + 200 = 500), spill warning, table_scan warning, row_mismatch warning
  const scan = root.children[0];
  assert.equal(scan.physicalOp, 'Table Scan');
  assert.equal(scan.objectName, 'dbo.Orders');
  assert.equal(scan.actualRows, 500);
  assert.equal(scan.actualElapsedMs, 10);
  assert.equal(scan.actualExecutions, 2);
  assert.ok(scan.warnings.some((w) => w.kind === 'spill'));
  assert.ok(scan.warnings.some((w) => w.kind === 'table_scan'));
  assert.ok(scan.warnings.some((w) => w.kind === 'row_mismatch'));

  // Child 2: Clustered Index Seek with index and predicate
  const seek = root.children[1];
  assert.equal(seek.physicalOp, 'Clustered Index Seek');
  assert.equal(seek.objectName, 'dbo.Customers');
  assert.equal(seek.indexName, 'PK_Customers');
  assert.equal(seek.actualExecutions, 150);
  assert.match(seek.predicate ?? '', /Customers.*CustomerId/);

  // Cost percentages should sum roughly to 100%
  const pctSum = (root.costPercent ?? 0) + (scan.costPercent ?? 0) + (seek.costPercent ?? 0);
  assert.ok(Math.abs(pctSum - 100) < 0.5, `Expected ~100%, got ${pctSum}`);
});

test('parseMssqlShowPlanXml handles DDL CREATE DATABASE without <RelOp> gracefully', () => {
  const ddlXml = `
  <ShowPlanXML xmlns="${SHOWPLAN_NS}" Version="1.539" Build="16.0.1000.6">
    <BatchSequence>
      <Batch>
        <Statements>
          <StmtSimple StatementCompId="1" StatementId="1" StatementText="CREATE DATABASE [student_lab_01]" StatementType="CREATE DATABASE" />
        </Statements>
      </Batch>
    </BatchSequence>
  </ShowPlanXML>`;

  const plan = parseMssqlShowPlanXml(ddlXml, createTestDomParser);
  assert.equal(plan.parseError, undefined);
  assert.equal(plan.isActual, false);
  assert.equal(plan.statements.length, 1);

  const stmt = plan.statements[0];
  assert.equal(stmt.isDdl, true);
  assert.equal(stmt.statementType, 'CREATE DATABASE');
  assert.equal(stmt.statementText, 'CREATE DATABASE [student_lab_01]');
  assert.equal(stmt.rootNodes.length, 0);
});

test('parsePgExplainJson converts PostgreSQL EXPLAIN JSON into unified PlanNode tree', () => {
  const pgJson = JSON.stringify([
    {
      Plan: {
        'Node Type': 'Hash Join',
        'Join Type': 'Inner',
        'Startup Cost': 1.5,
        'Total Cost': 50.0,
        'Plan Rows': 100,
        'Actual Rows': 98,
        'Actual Loops': 1,
        'Actual Total Time': 2.45,
        'Hash Cond': '(orders.customer_id = customers.id)',
        Plans: [
          {
            'Node Type': 'Seq Scan',
            Schema: 'public',
            'Relation Name': 'orders',
            'Startup Cost': 0.0,
            'Total Cost': 30.0,
            'Plan Rows': 100,
            'Actual Rows': 100,
            'Actual Total Time': 1.1,
          },
        ],
      },
      'Planning Time': 0.21,
      'Execution Time': 2.68,
    },
  ]);

  const plan = parsePgExplainJson(pgJson);
  assert.equal(plan.parseError, undefined);
  assert.equal(plan.engine, 'postgres');
  assert.equal(plan.isActual, true);
  assert.equal(plan.planningTimeMs, 0.21);
  assert.equal(plan.executionTimeMs, 2.68);
  assert.equal(plan.statements.length, 1);
  assert.equal(plan.statements[0].rootNodes[0].physicalOp, 'Hash Join');
  assert.equal(plan.statements[0].rootNodes[0].children[0].objectName, 'public.orders');
  assert.ok(
    plan.statements[0].rootNodes[0].children[0].warnings.some((w) => w.kind === 'table_scan'),
  );
});

// ============================================================================
// 2. Database DDL detector tests (CREATE / DROP / ALTER DATABASE)
// ============================================================================

test('containsDatabaseDdl detects CREATE/DROP/ALTER DATABASE in multi-batch SQL ignoring comments and strings', () => {
  assert.equal(containsDatabaseDdl('CREATE DATABASE ShopTest;'), true);
  assert.equal(containsDatabaseDdl('  drop   database [Old_DB] '), true);
  assert.equal(containsDatabaseDdl('alter\n  DATABASE MyDb SET RECOVERY SIMPLE;'), true);
  assert.equal(containsDatabaseDdl('CREATE /* inline */ DATABASE LabDB\nGO\nUSE LabDB;\nGO\nSELECT 1;'), true);

  // Multi-batch script where batch 1 creates DB and batch 2 has another statement
  const multiBatch = `
    -- Student script
    /* Preparing workspace */
    CREATE DATABASE student_db_42;
    GO
    USE student_db_42;
    GO
    CREATE TABLE dbo.Items (Id INT PRIMARY KEY);
  `;
  assert.equal(containsDatabaseDdl(multiBatch), true);

  // Must NOT trigger on comments or string literals
  assert.equal(containsDatabaseDdl('-- CREATE DATABASE commented_out\nSELECT 1;'), false);
  assert.equal(containsDatabaseDdl('/* DROP DATABASE inside_block_comment */ SELECT 1;'), false);
  assert.equal(containsDatabaseDdl("SELECT 'CREATE DATABASE not_real' AS msg;"), false);
  assert.equal(containsDatabaseDdl('SELECT $$DROP DATABASE dollar_quoted$$;'), false);
  assert.equal(containsDatabaseDdl("SELECT E'it\\'s ALTER DATABASE inside string';"), false);
  assert.equal(containsDatabaseDdl('CREATE TABLE dbo.Databases (Id INT);'), false);
});

// ============================================================================
// 3. Per-connection database isolation and hasAccess filtering tests
// ============================================================================

test('getAccessibleDatabasesForConnection strictly isolates by connectionId and filters hasAccess', () => {
  const databasesByConn = {
    'conn-sa': [
      { name: 'db1', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'db2', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'ShopDB', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'master', isSystem: true, hasAccess: true, isOwner: false },
      { name: 'model', isSystem: true, hasAccess: true, isOwner: false },
      { name: 'msdb', isSystem: true, hasAccess: true, isOwner: false },
      { name: 'tempdb', isSystem: true, hasAccess: true, isOwner: false },
    ],
    'conn-student': [
      { name: 'shopTest', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'test3242', isSystem: false, hasAccess: true, isOwner: true },
      { name: 'ShopDB', isSystem: false, hasAccess: false, isOwner: false },
      { name: 'db1', isSystem: false, hasAccess: false, isOwner: false },
      { name: 'master', isSystem: true, hasAccess: true, isOwner: false },
      { name: 'tempdb', isSystem: true, hasAccess: true, isOwner: false },
    ],
  };

  // Student sees ONLY their accessible DBs (no locked ShopDB/db1, no noisy tempdb, no sa DBs)
  const studentDbs = getAccessibleDatabasesForConnection(databasesByConn, 'conn-student', {
    defaultDatabase: 'master',
    currentDatabase: 'master',
  });
  assert.deepEqual(studentDbs, ['shopTest', 'test3242', 'master']);

  // sa sees their own accessible DBs without leaking into student, hiding model/msdb/tempdb
  const saDbs = getAccessibleDatabasesForConnection(databasesByConn, 'conn-sa', {
    defaultDatabase: 'master',
    currentDatabase: 'master',
  });
  assert.deepEqual(saDbs, ['db1', 'db2', 'ShopDB', 'master']);

  // Unknown connection never falls back to another connection's cached list
  const unknownDbs = getAccessibleDatabasesForConnection(databasesByConn, 'conn-other', {
    defaultDatabase: 'postgres',
  });
  assert.deepEqual(unknownDbs, ['postgres']);
});

// ============================================================================
// 4. ERD inline cardinality marker geometry tests (all 4 directions)
// ============================================================================

test('computeCardinalityGeometry places inline symbols strictly outside node boundary for all 4 directions', () => {
  const directions: CardinalityDirection[] = ['left', 'right', 'top', 'bottom'];
  const kinds: CardinalityKind[] = ['one', 'many'];
  const anchorX = 120;
  const anchorY = 240;

  for (const dir of directions) {
    const { dx, dy } = getOutwardVector(dir);
    for (const kind of kinds) {
      const geo = computeCardinalityGeometry(anchorX, anchorY, dir, kind);
      assert.equal(geo.direction, dir);
      assert.equal(geo.kind, kind);

      // Every single point (stem, bars, crow's foot prongs, apex) must lie strictly outside the node border
      assert.equal(
        isCardinalityStrictlyOutside(geo),
        true,
        `Expected ${kind} marker on ${dir} side to lie strictly outside node boundary`,
      );

      // Connecting edge attachment point sits at exact fixed pixel offset along outward normal
      assert.equal(geo.edgeAttach.x, anchorX + dx * CARDINALITY_ATTACH_OFFSET);
      assert.equal(geo.edgeAttach.y, anchorY + dy * CARDINALITY_ATTACH_OFFSET);

      // Verify perpendicular span matches fixed pixel geometry
      assert.ok(geo.points.length >= 6);
      assert.ok(geo.segments.length >= 3);

      if (kind === 'one') {
        assert.equal(geo.forkPath, '');
      } else {
        assert.ok(geo.forkPath.startsWith('M '));
        assert.ok(geo.forkPath.includes(' L '));
      }
    }
  }
});

// ============================================================================
// 5. SQL file byte decoding tests (UTF-8, UTF-8 with BOM, Windows-1251)
// ============================================================================

test('decodeSqlBytes handles UTF-8, UTF-8 with BOM, and Windows-1251 Cyrillic scripts', () => {
  const encoder = new TextEncoder();
  const sample = "SELECT N'Привет, мир!' AS greeting;";

  // Plain UTF-8
  const utf8Bytes = encoder.encode(sample);
  const utf8Result = decodeSqlBytes(utf8Bytes);
  assert.equal(utf8Result.encoding, 'utf-8');
  assert.equal(utf8Result.text, sample);

  // UTF-8 with BOM (EF BB BF) — BOM must be stripped
  const bomBytes = new Uint8Array(3 + utf8Bytes.length);
  bomBytes.set([0xef, 0xbb, 0xbf], 0);
  bomBytes.set(utf8Bytes, 3);
  const bomResult = decodeSqlBytes(bomBytes);
  assert.equal(bomResult.encoding, 'utf-8-bom');
  assert.equal(bomResult.text, sample);
  assert.equal(bomResult.text.startsWith('\uFEFF'), false);

  // Windows-1251 bytes for "SELECT 'Привет';"
  // П=0xCF, р=0xF0, и=0xE8, в=0xE2, е=0xE5, т=0xF2
  const prefix = encoder.encode("SELECT '");
  const cyrillicWin1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
  const suffix = encoder.encode("';");
  const win1251Bytes = new Uint8Array(prefix.length + cyrillicWin1251.length + suffix.length);
  win1251Bytes.set(prefix, 0);
  win1251Bytes.set(cyrillicWin1251, prefix.length);
  win1251Bytes.set(suffix, prefix.length + cyrillicWin1251.length);

  const win1251Result = decodeSqlBytes(win1251Bytes);
  assert.equal(win1251Result.encoding, 'windows-1251');
  assert.equal(win1251Result.text, "SELECT 'Привет';");

  // Empty file decodes as empty UTF-8
  const emptyResult = decodeSqlBytes(new Uint8Array(0));
  assert.equal(emptyResult.encoding, 'utf-8');
  assert.equal(emptyResult.text, '');
});

// ============================================================================
// 6. Default SQL filename generation tests
// ============================================================================

test('buildDefaultSqlFileName reuses existing fileName or builds query_<db>_YYYY-MM-DD.sql', () => {
  const fixedDate = new Date(2026, 11, 21); // 2026-12-21 local

  assert.equal(
    buildDefaultSqlFileName({ fileName: 'lab04_joins.sql', database: 'ShopDB', date: fixedDate }),
    'lab04_joins.sql',
  );

  assert.equal(
    buildDefaultSqlFileName({ fileName: '   ', database: 'ShopDB', date: fixedDate }),
    'query_ShopDB_2026-12-21.sql',
  );

  assert.equal(
    buildDefaultSqlFileName({ database: 'my lab/db:01', date: fixedDate }),
    'query_my_lab_db_01_2026-12-21.sql',
  );

  assert.equal(
    buildDefaultSqlFileName({ database: '', date: fixedDate }),
    'query_db_2026-12-21.sql',
  );

  assert.equal(
    buildDefaultSqlFileName({ database: 'Учебная БД', date: new Date(2026, 0, 5) }),
    'query_Учебная_БД_2026-01-05.sql',
  );
});
