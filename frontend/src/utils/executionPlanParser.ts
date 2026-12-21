import type { DbEngine, ExplainResult } from '../types/api';

export const SHOWPLAN_NS = 'http://schemas.microsoft.com/sqlserver/2004/07/showplan';

export interface PlanWarning {
  kind:
    | 'table_scan'
    | 'index_scan'
    | 'row_mismatch'
    | 'spill'
    | 'no_join_predicate'
    | 'implicit_conversion'
    | 'missing_index'
    | 'other';
  severity: 'warning' | 'info';
  message: string;
}

export interface PlanNode {
  id: string;
  nodeId?: number;
  physicalOp: string;
  logicalOp?: string;
  objectName?: string;
  database?: string;
  schema?: string;
  table?: string;
  indexName?: string;
  estimateRows?: number;
  actualRows?: number;
  actualExecutions?: number;
  actualElapsedMs?: number;
  startupCost?: number;
  subtreeCost?: number;
  selfCost?: number;
  costPercent?: number;
  estimateIO?: number;
  estimateCPU?: number;
  outputList?: string[];
  predicate?: string;
  warnings: PlanWarning[];
  extra?: string;
  children: PlanNode[];
}

export interface ParsedStatementPlan {
  statementId?: string;
  statementType: string;
  statementText?: string;
  statementSubtreeCost?: number;
  statementEstRows?: number;
  isDdl: boolean;
  rootNodes: PlanNode[];
  missingIndexes: string[];
}

export interface ParsedExecutionPlan {
  engine: DbEngine;
  format: string;
  isActual: boolean;
  statements: ParsedStatementPlan[];
  planningTimeMs?: number;
  executionTimeMs?: number;
  totalCost: number;
  rawPlan: string;
  parseError?: string;
}

/** Minimal DOM-like interface satisfied by browser Element/Document and test adapters. */
interface XmlElementLike {
  localName?: string;
  tagName?: string;
  nodeType?: number;
  getAttribute(name: string): string | null;
  children?: ArrayLike<XmlElementLike>;
  childNodes?: ArrayLike<XmlElementLike>;
  getElementsByTagNameNS?: (ns: string, localName: string) => ArrayLike<XmlElementLike>;
  getElementsByTagName?: (name: string) => ArrayLike<XmlElementLike>;
}

interface XmlDocumentLike extends XmlElementLike {
  documentElement: XmlElementLike | null;
}

function getLocalName(el: XmlElementLike): string {
  if (el.localName) return el.localName;
  const tag = el.tagName ?? '';
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function getChildElements(el: XmlElementLike): XmlElementLike[] {
  if (el.children) {
    return Array.from(el.children);
  }
  if (el.childNodes) {
    return Array.from(el.childNodes).filter((n) => n.nodeType === 1);
  }
  return [];
}

function findElementsByLocalName(
  root: XmlDocumentLike | XmlElementLike,
  localName: string,
): XmlElementLike[] {
  if (root.getElementsByTagNameNS) {
    const nsMatches = Array.from(root.getElementsByTagNameNS(SHOWPLAN_NS, localName));
    if (nsMatches.length > 0) return nsMatches;
    const anyNsMatches = Array.from(root.getElementsByTagNameNS('*', localName));
    if (anyNsMatches.length > 0) return anyNsMatches;
  }
  if (root.getElementsByTagName) {
    const direct = Array.from(root.getElementsByTagName(localName));
    if (direct.length > 0) return direct;
  }
  const results: XmlElementLike[] = [];
  const walk = (node: XmlElementLike) => {
    for (const child of getChildElements(node)) {
      if (getLocalName(child) === localName) {
        results.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return results;
}

function parseOptionalNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function cleanBracketIdent(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function formatObjectDisplay(
  schema?: string,
  table?: string,
  database?: string,
): string | undefined {
  if (schema && table) return `${schema}.${table}`;
  if (table) return table;
  if (database) return database;
  return undefined;
}

function computeHeuristicWarnings(node: PlanNode): PlanWarning[] {
  const warnings: PlanWarning[] = [...node.warnings];
  const opLower = node.physicalOp.toLowerCase();

  if (opLower === 'table scan' || opLower === 'seq scan') {
    warnings.push({
      kind: 'table_scan',
      severity: 'warning',
      message: `${node.physicalOp}${node.objectName ? ` on ${node.objectName}` : ''}: full table scan`,
    });
  } else if (opLower === 'clustered index scan' || opLower === 'index scan') {
    warnings.push({
      kind: 'index_scan',
      severity: 'info',
      message: `${node.physicalOp}${node.objectName ? ` on ${node.objectName}` : ''}: scanning entire index`,
    });
  }

  if (
    node.actualRows !== undefined &&
    node.estimateRows !== undefined &&
    Math.max(node.actualRows, node.estimateRows) >= 10
  ) {
    const est = Math.max(node.estimateRows, 0.1);
    const act = Math.max(node.actualRows, 0.1);
    const ratio = Math.max(act / est, est / act);
    if (ratio >= 10) {
      warnings.push({
        kind: 'row_mismatch',
        severity: 'warning',
        message: `Row estimate mismatch: est ${Math.round(node.estimateRows)} vs actual ${Math.round(node.actualRows)} (${ratio.toFixed(1)}x)`,
      });
    }
  }

  return warnings;
}

function finalizeNodeCostsAndWarnings(node: PlanNode, rootTotalCost: number): void {
  for (const child of node.children) {
    finalizeNodeCostsAndWarnings(child, rootTotalCost);
  }

  if (node.subtreeCost !== undefined) {
    const childrenSubtreeSum = node.children.reduce(
      (sum, ch) => sum + (ch.subtreeCost ?? 0),
      0,
    );
    const selfCost = Math.max(0, node.subtreeCost - childrenSubtreeSum);
    node.selfCost = selfCost;
    if (rootTotalCost > 0) {
      node.costPercent = Math.min(100, Math.max(0, (selfCost / rootTotalCost) * 100));
    } else {
      node.costPercent = 0;
    }
  }

  node.warnings = computeHeuristicWarnings(node);
}

function hasAnyActualMetrics(nodes: PlanNode[]): boolean {
  for (const n of nodes) {
    if (
      n.actualRows !== undefined ||
      n.actualElapsedMs !== undefined ||
      n.actualExecutions !== undefined
    ) {
      return true;
    }
    if (hasAnyActualMetrics(n.children)) return true;
  }
  return false;
}

function parseRelOpElement(
  el: XmlElementLike,
  idPrefix: string,
  seq: { value: number },
): PlanNode {
  const nodeId = parseOptionalNumber(el.getAttribute('NodeId'));
  const physicalOp = el.getAttribute('PhysicalOp') ?? 'Operator';
  const logicalOp = el.getAttribute('LogicalOp') ?? undefined;
  const estimateRows = parseOptionalNumber(el.getAttribute('EstimateRows'));
  const subtreeCost = parseOptionalNumber(el.getAttribute('EstimatedTotalSubtreeCost'));
  const estimateIO = parseOptionalNumber(el.getAttribute('EstimateIO'));
  const estimateCPU = parseOptionalNumber(el.getAttribute('EstimateCPU'));

  let database: string | undefined;
  let schema: string | undefined;
  let table: string | undefined;
  let indexName: string | undefined;
  let actualRows: number | undefined;
  let actualExecutions: number | undefined;
  let actualElapsedMs: number | undefined;
  let predicate: string | undefined;
  const outputList: string[] = [];
  const warnings: PlanWarning[] = [];
  const children: PlanNode[] = [];

  // Traverse direct descendants of this <RelOp>, stopping at nested <RelOp> children
  const visitOwnedDescendants = (parent: XmlElementLike) => {
    for (const child of getChildElements(parent)) {
      const name = getLocalName(child);
      if (name === 'RelOp') {
        children.push(parseRelOpElement(child, idPrefix, seq));
        continue;
      }

      if (name === 'Object') {
        if (!table) {
          database = cleanBracketIdent(child.getAttribute('Database'));
          schema = cleanBracketIdent(child.getAttribute('Schema'));
          table = cleanBracketIdent(child.getAttribute('Table'));
        }
        if (!indexName) {
          indexName = cleanBracketIdent(child.getAttribute('Index'));
        }
      } else if (name === 'RunTimeCountersPerThread') {
        const r = parseOptionalNumber(child.getAttribute('ActualRows'));
        if (r !== undefined) {
          actualRows = (actualRows ?? 0) + r;
        }
        const ex = parseOptionalNumber(child.getAttribute('ActualExecutions'));
        if (ex !== undefined) {
          actualExecutions = (actualExecutions ?? 0) + ex;
        }
        const ms = parseOptionalNumber(child.getAttribute('ActualElapsedms'));
        if (ms !== undefined) {
          actualElapsedMs = actualElapsedMs !== undefined ? Math.max(actualElapsedMs, ms) : ms;
        }
      } else if (name === 'Warnings') {
        const noJoin = child.getAttribute('NoJoinPredicate');
        if (noJoin === 'true' || noJoin === '1') {
          warnings.push({
            kind: 'no_join_predicate',
            severity: 'warning',
            message: 'No Join Predicate (possible Cartesian product)',
          });
        }
        const fullUpdate = child.getAttribute('FullUpdateForOnlineIndexBuild');
        if (fullUpdate === 'true') {
          warnings.push({
            kind: 'other',
            severity: 'info',
            message: 'FullUpdateForOnlineIndexBuild',
          });
        }
        for (const wChild of getChildElements(child)) {
          const wName = getLocalName(wChild);
          if (wName === 'SpillToTempDb' || wName === 'SortSpillDetails' || wName === 'HashSpillDetails') {
            warnings.push({
              kind: 'spill',
              severity: 'warning',
              message: `Spill to tempdb (${wName})`,
            });
          } else if (wName === 'PlanAffectingConvert') {
            const expr = wChild.getAttribute('Expression');
            warnings.push({
              kind: 'implicit_conversion',
              severity: 'warning',
              message: expr ? `Implicit conversion: ${expr}` : 'Plan-affecting implicit conversion',
            });
          } else if (wName === 'ColumnsWithNoStatistics') {
            warnings.push({
              kind: 'other',
              severity: 'warning',
              message: 'Columns with no statistics',
            });
          } else if (wName === 'MemoryGrantWarning') {
            warnings.push({
              kind: 'other',
              severity: 'warning',
              message: wChild.getAttribute('GrantWarningKind') ?? 'Memory grant warning',
            });
          } else {
            warnings.push({
              kind: 'other',
              severity: 'warning',
              message: wName,
            });
          }
        }
        continue;
      } else if (name === 'OutputList') {
        for (const colRef of getChildElements(child)) {
          if (getLocalName(colRef) === 'ColumnReference') {
            const col = cleanBracketIdent(colRef.getAttribute('Column'));
            const tbl = cleanBracketIdent(colRef.getAttribute('Table'));
            if (col) {
              outputList.push(tbl ? `${tbl}.${col}` : col);
            }
          }
        }
        continue;
      } else if (name === 'Predicate' || name === 'HashKeysProbe' || name === 'SeekPredicates') {
        if (!predicate) {
          const scalars = findElementsByLocalName(child, 'ScalarOperator');
          const expr = scalars
            .map((s) => s.getAttribute('ScalarString'))
            .filter((s): s is string => Boolean(s && s.trim()))
            .join(' AND ');
          if (expr) predicate = expr;
        }
      }

      visitOwnedDescendants(child);
    }
  };

  visitOwnedDescendants(el);

  const uniqueId = `${idPrefix}-n${nodeId ?? seq.value++}`;
  const extraParts: string[] = [];
  if (logicalOp && logicalOp !== physicalOp) {
    extraParts.push(`Logical: ${logicalOp}`);
  }
  if (estimateCPU !== undefined) {
    extraParts.push(`CPU: ${estimateCPU.toFixed(6)}`);
  }
  if (estimateIO !== undefined) {
    extraParts.push(`IO: ${estimateIO.toFixed(6)}`);
  }

  return {
    id: uniqueId,
    nodeId,
    physicalOp,
    logicalOp,
    objectName: formatObjectDisplay(schema, table, database),
    database,
    schema,
    table,
    indexName,
    estimateRows,
    actualRows,
    actualExecutions,
    actualElapsedMs,
    subtreeCost,
    estimateIO,
    estimateCPU,
    outputList: outputList.length > 0 ? outputList : undefined,
    predicate,
    warnings,
    extra: extraParts.length > 0 ? extraParts.join(' • ') : undefined,
    children,
  };
}

function extractMissingIndexes(stmtEl: XmlElementLike): string[] {
  const missing: string[] = [];
  const groups = findElementsByLocalName(stmtEl, 'MissingIndexGroup');
  for (const grp of groups) {
    const impact = grp.getAttribute('Impact');
    const idxEls = findElementsByLocalName(grp, 'MissingIndex');
    for (const idx of idxEls) {
      const schema = cleanBracketIdent(idx.getAttribute('Schema')) ?? 'dbo';
      const table = cleanBracketIdent(idx.getAttribute('Table')) ?? '?';
      const cols: string[] = [];
      for (const cg of findElementsByLocalName(idx, 'ColumnGroup')) {
        const usage = cg.getAttribute('Usage') ?? '';
        const colNames = findElementsByLocalName(cg, 'Column')
          .map((c) => cleanBracketIdent(c.getAttribute('Name')))
          .filter((n): n is string => Boolean(n));
        if (colNames.length > 0) {
          cols.push(`${usage}(${colNames.join(', ')})`);
        }
      }
      missing.push(
        `ON ${schema}.${table} ${cols.join(' ')}${impact ? ` (Impact: ${Number(impact).toFixed(1)}%)` : ''}`.trim(),
      );
    }
  }
  return missing;
}

/**
 * Parses SQL Server `ShowPlanXML` (both estimated `SHOWPLAN_XML` and actual `STATISTICS XML`)
 * using `DOMParser` with namespace `http://schemas.microsoft.com/sqlserver/2004/07/showplan`.
 */
export function parseMssqlShowPlanXml(
  rawXml: string,
  domParserFactory?: () => { parseFromString(str: string, type: string): XmlDocumentLike },
): ParsedExecutionPlan {
  const emptyError = (msg: string): ParsedExecutionPlan => ({
    engine: 'mssql',
    format: 'xml',
    isActual: false,
    statements: [],
    totalCost: 0,
    rawPlan: rawXml,
    parseError: msg,
  });

  if (!rawXml || !rawXml.trim()) {
    return emptyError('Empty ShowPlanXML payload');
  }

  let doc: XmlDocumentLike;
  try {
    if (domParserFactory) {
      doc = domParserFactory().parseFromString(rawXml, 'application/xml');
    } else if (typeof DOMParser !== 'undefined') {
      doc = new DOMParser().parseFromString(rawXml, 'application/xml') as unknown as XmlDocumentLike;
    } else {
      return emptyError('DOMParser is not available in this environment');
    }
  } catch (err) {
    return emptyError(err instanceof Error ? err.message : 'XML parse error');
  }

  const parserErrors = findElementsByLocalName(doc, 'parsererror');
  if (parserErrors.length > 0 || !doc.documentElement) {
    return emptyError('Invalid ShowPlanXML document');
  }

  // Extract statements from <BatchSequence>/<Batch>/<Statements>/<StmtSimple> (or other Stmt* nodes)
  const statementsContainers = findElementsByLocalName(doc, 'Statements');
  const stmtElements: XmlElementLike[] = [];
  for (const container of statementsContainers) {
    for (const child of getChildElements(container)) {
      const name = getLocalName(child);
      if (name.startsWith('Stmt')) {
        stmtElements.push(child);
      }
    }
  }

  // Fallback if XML has <StmtSimple> directly without <Statements> wrapper
  if (stmtElements.length === 0) {
    stmtElements.push(...findElementsByLocalName(doc, 'StmtSimple'));
  }

  const statements: ParsedStatementPlan[] = [];
  let grandTotalCost = 0;
  let isActual = false;
  let maxElapsedMs: number | undefined;
  const seq = { value: 1 };

  const collectMaxElapsed = (node: PlanNode) => {
    if (node.actualElapsedMs !== undefined) {
      maxElapsedMs =
        maxElapsedMs !== undefined ? Math.max(maxElapsedMs, node.actualElapsedMs) : node.actualElapsedMs;
    }
    for (const ch of node.children) collectMaxElapsed(ch);
  };

  if (stmtElements.length > 0) {
    stmtElements.forEach((stmtEl, idx) => {
      const statementId = stmtEl.getAttribute('StatementId') ?? String(idx + 1);
      const statementType =
        stmtEl.getAttribute('StatementType') ??
        getLocalName(stmtEl).replace(/^Stmt/, '').toUpperCase();
      const statementText = stmtEl.getAttribute('StatementText')?.trim() ?? undefined;
      const statementSubtreeCost = parseOptionalNumber(stmtEl.getAttribute('StatementSubTreeCost'));
      const statementEstRows = parseOptionalNumber(stmtEl.getAttribute('StatementEstRows'));

      // Find top-level <RelOp> inside <QueryPlan> (or directly inside <StmtSimple>)
      const queryPlans = findElementsByLocalName(stmtEl, 'QueryPlan');
      const rootNodes: PlanNode[] = [];

      if (queryPlans.length > 0) {
        for (const qp of queryPlans) {
          for (const ch of getChildElements(qp)) {
            if (getLocalName(ch) === 'RelOp') {
              rootNodes.push(parseRelOpElement(ch, `s${idx}`, seq));
            }
          }
        }
      } else {
        for (const ch of getChildElements(stmtEl)) {
          if (getLocalName(ch) === 'RelOp') {
            rootNodes.push(parseRelOpElement(ch, `s${idx}`, seq));
          }
        }
      }

      const stmtRootCost =
        statementSubtreeCost ??
        rootNodes.reduce((sum, n) => sum + (n.subtreeCost ?? 0), 0);

      for (const root of rootNodes) {
        finalizeNodeCostsAndWarnings(root, stmtRootCost > 0 ? stmtRootCost : root.subtreeCost ?? 0);
        collectMaxElapsed(root);
      }

      if (hasAnyActualMetrics(rootNodes)) {
        isActual = true;
      }

      grandTotalCost += stmtRootCost;

      statements.push({
        statementId,
        statementType,
        statementText,
        statementSubtreeCost: stmtRootCost > 0 ? stmtRootCost : undefined,
        statementEstRows,
        isDdl: rootNodes.length === 0,
        rootNodes,
        missingIndexes: extractMissingIndexes(stmtEl),
      });
    });
  } else {
    // Fallback: standalone <RelOp> nodes directly inside <ShowPlanXML>
    const rootRelOps: PlanNode[] = [];
    const findTopRelOps = (el: XmlElementLike) => {
      for (const ch of getChildElements(el)) {
        if (getLocalName(ch) === 'RelOp') {
          rootRelOps.push(parseRelOpElement(ch, 's0', seq));
        } else {
          findTopRelOps(ch);
        }
      }
    };
    findTopRelOps(doc.documentElement);

    const total = rootRelOps.reduce((sum, n) => sum + (n.subtreeCost ?? 0), 0);
    for (const root of rootRelOps) {
      finalizeNodeCostsAndWarnings(root, total > 0 ? total : root.subtreeCost ?? 0);
      collectMaxElapsed(root);
    }
    if (hasAnyActualMetrics(rootRelOps)) isActual = true;
    grandTotalCost = total;

    if (rootRelOps.length > 0) {
      statements.push({
        statementId: '1',
        statementType: 'QUERY',
        isDdl: false,
        rootNodes: rootRelOps,
        missingIndexes: [],
      });
    }
  }

  return {
    engine: 'mssql',
    format: 'xml',
    isActual,
    statements,
    executionTimeMs: maxElapsedMs,
    totalCost: grandTotalCost,
    rawPlan: rawXml,
  };
}

/**
 * Parses PostgreSQL `EXPLAIN (FORMAT JSON)` / `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`
 * into the same unified `ParsedExecutionPlan` / `PlanNode` model.
 */
export function parsePgExplainJson(rawJson: string): ParsedExecutionPlan {
  const emptyError = (msg: string): ParsedExecutionPlan => ({
    engine: 'postgres',
    format: 'json',
    isActual: false,
    statements: [],
    totalCost: 0,
    rawPlan: rawJson,
    parseError: msg,
  });

  if (!rawJson || !rawJson.trim()) {
    return emptyError('Empty PostgreSQL EXPLAIN JSON payload');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return emptyError(err instanceof Error ? err.message : 'Invalid JSON');
  }

  const items = Array.isArray(parsed) ? parsed : [parsed];
  const statements: ParsedStatementPlan[] = [];
  let planningTimeMs: number | undefined;
  let executionTimeMs: number | undefined;
  let grandTotalCost = 0;
  let isActual = false;
  let seq = 0;

  const parsePgNode = (raw: Record<string, unknown>, idPrefix: string): PlanNode => {
    const id = `${idPrefix}-n${seq++}`;
    const physicalOp = typeof raw['Node Type'] === 'string' ? raw['Node Type'] : 'Plan';
    const schema = typeof raw['Schema'] === 'string' ? raw['Schema'] : undefined;
    const table = typeof raw['Relation Name'] === 'string' ? raw['Relation Name'] : undefined;
    const indexName = typeof raw['Index Name'] === 'string' ? raw['Index Name'] : undefined;
    const startupCost = typeof raw['Startup Cost'] === 'number' ? raw['Startup Cost'] : undefined;
    const subtreeCost = typeof raw['Total Cost'] === 'number' ? raw['Total Cost'] : undefined;
    const estimateRows = typeof raw['Plan Rows'] === 'number' ? raw['Plan Rows'] : undefined;
    const actualRows = typeof raw['Actual Rows'] === 'number' ? raw['Actual Rows'] : undefined;
    const actualExecutions =
      typeof raw['Actual Loops'] === 'number' ? raw['Actual Loops'] : undefined;
    const actualElapsedMs =
      typeof raw['Actual Total Time'] === 'number' ? raw['Actual Total Time'] : undefined;

    const predicateCandidates = ['Filter', 'Index Cond', 'Hash Cond', 'Merge Cond', 'Join Filter', 'Recheck Cond'];
    const predicates = predicateCandidates
      .map((k) => (typeof raw[k] === 'string' ? `${k}: ${raw[k]}` : null))
      .filter((s): s is string => Boolean(s));

    const extraParts: string[] = [];
    if (typeof raw['Join Type'] === 'string') extraParts.push(`Join: ${raw['Join Type']}`);
    if (typeof raw['Strategy'] === 'string') extraParts.push(`Strategy: ${raw['Strategy']}`);
    if (typeof raw['Sort Key'] === 'object' && Array.isArray(raw['Sort Key'])) {
      extraParts.push(`Sort Key: ${(raw['Sort Key'] as string[]).join(', ')}`);
    }
    if (typeof raw['Shared Hit Blocks'] === 'number' || typeof raw['Shared Read Blocks'] === 'number') {
      const hit = typeof raw['Shared Hit Blocks'] === 'number' ? raw['Shared Hit Blocks'] : 0;
      const read = typeof raw['Shared Read Blocks'] === 'number' ? raw['Shared Read Blocks'] : 0;
      extraParts.push(`Buffers: hit=${hit}, read=${read}`);
    }

    const outputList = Array.isArray(raw['Output'])
      ? (raw['Output'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : undefined;

    const childrenRaw = Array.isArray(raw['Plans']) ? (raw['Plans'] as Record<string, unknown>[]) : [];
    const children = childrenRaw.map((ch) => parsePgNode(ch, idPrefix));

    return {
      id,
      physicalOp,
      objectName: formatObjectDisplay(schema, table),
      schema,
      table,
      indexName,
      estimateRows,
      actualRows,
      actualExecutions,
      actualElapsedMs,
      startupCost,
      subtreeCost,
      outputList,
      predicate: predicates.length > 0 ? predicates.join(' • ') : undefined,
      warnings: [],
      extra: extraParts.length > 0 ? extraParts.join(' • ') : undefined,
      children,
    };
  };

  items.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    if (typeof rec['Planning Time'] === 'number') {
      planningTimeMs = rec['Planning Time'];
    }
    if (typeof rec['Execution Time'] === 'number') {
      executionTimeMs = rec['Execution Time'];
      isActual = true;
    }
    if (rec['Plan'] && typeof rec['Plan'] === 'object') {
      const rootNode = parsePgNode(rec['Plan'] as Record<string, unknown>, `pg${idx}`);
      const total = rootNode.subtreeCost ?? 0;
      finalizeNodeCostsAndWarnings(rootNode, total);
      if (hasAnyActualMetrics([rootNode])) {
        isActual = true;
      }
      grandTotalCost += total;
      statements.push({
        statementId: String(idx + 1),
        statementType: 'QUERY',
        statementSubtreeCost: total > 0 ? total : undefined,
        statementEstRows: rootNode.estimateRows,
        isDdl: false,
        rootNodes: [rootNode],
        missingIndexes: [],
      });
    }
  });

  return {
    engine: 'postgres',
    format: 'json',
    isActual,
    statements,
    planningTimeMs,
    executionTimeMs,
    totalCost: grandTotalCost,
    rawPlan: rawJson,
  };
}

/**
 * Unified entry point accepting backend `ExplainResult` for either SQL Server or PostgreSQL.
 */
export function parseExecutionPlan(plan: ExplainResult): ParsedExecutionPlan {
  if (plan.engine === 'mssql' || plan.format.toLowerCase() === 'xml') {
    return parseMssqlShowPlanXml(plan.rawPlan);
  }
  return parsePgExplainJson(plan.rawPlan);
}
