import type {
  CheckConstraintSpec,
  ColumnSpec,
  DbEngine,
  ForeignKeyAction,
  ForeignKeySpec,
  IdentityStrategy,
  IndexSpec,
  TableDefinition,
  TableSpec,
  UniqueConstraintSpec,
} from '../types/api';

export type DataTypeParamKind = 'none' | 'length' | 'precisionScale';

export interface DataTypeOption {
  value: string;
  label: string;
  paramKind: DataTypeParamKind;
  defaultLength?: string;
  defaultPrecision?: string;
  defaultScale?: string;
  allowMax?: boolean;
}

export const PG_DATA_TYPES: DataTypeOption[] = [
  { value: 'integer', label: 'integer (int4)', paramKind: 'none' },
  { value: 'bigint', label: 'bigint (int8)', paramKind: 'none' },
  { value: 'smallint', label: 'smallint (int2)', paramKind: 'none' },
  { value: 'serial', label: 'serial', paramKind: 'none' },
  { value: 'bigserial', label: 'bigserial', paramKind: 'none' },
  { value: 'smallserial', label: 'smallserial', paramKind: 'none' },
  { value: 'numeric', label: 'numeric(p,s)', paramKind: 'precisionScale', defaultPrecision: '10', defaultScale: '2' },
  { value: 'real', label: 'real (float4)', paramKind: 'none' },
  { value: 'double precision', label: 'double precision (float8)', paramKind: 'none' },
  { value: 'varchar', label: 'varchar(n)', paramKind: 'length', defaultLength: '255' },
  { value: 'char', label: 'char(n)', paramKind: 'length', defaultLength: '10' },
  { value: 'text', label: 'text', paramKind: 'none' },
  { value: 'boolean', label: 'boolean', paramKind: 'none' },
  { value: 'date', label: 'date', paramKind: 'none' },
  { value: 'time', label: 'time', paramKind: 'none' },
  { value: 'timestamp', label: 'timestamp', paramKind: 'none' },
  { value: 'timestamptz', label: 'timestamptz', paramKind: 'none' },
  { value: 'uuid', label: 'uuid', paramKind: 'none' },
  { value: 'json', label: 'json', paramKind: 'none' },
  { value: 'jsonb', label: 'jsonb', paramKind: 'none' },
  { value: 'bytea', label: 'bytea', paramKind: 'none' },
];

export const MSSQL_DATA_TYPES: DataTypeOption[] = [
  { value: 'int', label: 'int', paramKind: 'none' },
  { value: 'bigint', label: 'bigint', paramKind: 'none' },
  { value: 'smallint', label: 'smallint', paramKind: 'none' },
  { value: 'tinyint', label: 'tinyint', paramKind: 'none' },
  { value: 'decimal', label: 'decimal(p,s)', paramKind: 'precisionScale', defaultPrecision: '10', defaultScale: '2' },
  { value: 'numeric', label: 'numeric(p,s)', paramKind: 'precisionScale', defaultPrecision: '10', defaultScale: '2' },
  { value: 'money', label: 'money', paramKind: 'none' },
  { value: 'float', label: 'float', paramKind: 'none' },
  { value: 'real', label: 'real', paramKind: 'none' },
  { value: 'bit', label: 'bit', paramKind: 'none' },
  { value: 'nvarchar', label: 'nvarchar(n|max)', paramKind: 'length', defaultLength: '255', allowMax: true },
  { value: 'varchar', label: 'varchar(n|max)', paramKind: 'length', defaultLength: '255', allowMax: true },
  { value: 'nchar', label: 'nchar(n)', paramKind: 'length', defaultLength: '10' },
  { value: 'char', label: 'char(n)', paramKind: 'length', defaultLength: '10' },
  { value: 'date', label: 'date', paramKind: 'none' },
  { value: 'time', label: 'time', paramKind: 'none' },
  { value: 'datetime2', label: 'datetime2', paramKind: 'none' },
  { value: 'datetimeoffset', label: 'datetimeoffset', paramKind: 'none' },
  { value: 'uniqueidentifier', label: 'uniqueidentifier', paramKind: 'none' },
  { value: 'varbinary', label: 'varbinary(n|max)', paramKind: 'length', defaultLength: 'max', allowMax: true },
  { value: 'xml', label: 'xml', paramKind: 'none' },
];

export const FK_ACTIONS: ForeignKeyAction[] = [
  'NO ACTION',
  'CASCADE',
  'SET NULL',
  'RESTRICT',
  'SET DEFAULT',
];

export function isPgSerialType(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower === 'serial' ||
    lower === 'bigserial' ||
    lower === 'smallserial' ||
    lower === 'serial2' ||
    lower === 'serial4' ||
    lower === 'serial8'
  );
}

export function pgSerialBaseType(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'smallserial' || lower === 'serial2') return 'smallint';
  if (lower === 'serial' || lower === 'serial4') return 'integer';
  if (lower === 'bigserial' || lower === 'serial8') return 'bigint';
  return null;
}

export function isIntegerLikeType(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower === 'integer' ||
    lower === 'int' ||
    lower === 'int4' ||
    lower === 'bigint' ||
    lower === 'int8' ||
    lower === 'smallint' ||
    lower === 'int2' ||
    lower === 'tinyint' ||
    isPgSerialType(lower)
  );
}

export function getDataTypeCatalog(engine: DbEngine): DataTypeOption[] {
  return engine === 'mssql' ? MSSQL_DATA_TYPES : PG_DATA_TYPES;
}

export interface ParsedDataType {
  base: string;
  length: string;
  precision: string;
  scale: string;
  isCustom: boolean;
}

export function parseDataType(raw: string, engine: DbEngine): ParsedDataType {
  const catalog = getDataTypeCatalog(engine);
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  let baseRaw = lower;
  let params = '';
  const parenIdx = lower.indexOf('(');
  if (parenIdx >= 0 && lower.endsWith(')')) {
    baseRaw = lower.slice(0, parenIdx).trim();
    params = lower.slice(parenIdx + 1, -1).trim();
  }

  // Normalize common PG aliases for dropdown display
  if (engine === 'postgres') {
    if (baseRaw === 'character varying') baseRaw = 'varchar';
    else if (baseRaw === 'character') baseRaw = 'char';
    else if (baseRaw === 'int' || baseRaw === 'int4') baseRaw = 'integer';
    else if (baseRaw === 'int2') baseRaw = 'smallint';
    else if (baseRaw === 'int8') baseRaw = 'bigint';
    else if (baseRaw === 'bool') baseRaw = 'boolean';
    else if (baseRaw === 'float4') baseRaw = 'real';
    else if (baseRaw === 'float8') baseRaw = 'double precision';
    else if (baseRaw === 'decimal') baseRaw = 'numeric';
    else if (baseRaw === 'timestamp without time zone') baseRaw = 'timestamp';
    else if (baseRaw === 'timestamp with time zone') baseRaw = 'timestamptz';
    else if (baseRaw === 'time without time zone') baseRaw = 'time';
  }

  const matched = catalog.find((o) => o.value === baseRaw);
  if (!matched) {
    return { base: trimmed, length: '', precision: '', scale: '', isCustom: true };
  }

  if (matched.paramKind === 'length') {
    return {
      base: matched.value,
      length: params || matched.defaultLength || '255',
      precision: '',
      scale: '',
      isCustom: false,
    };
  }
  if (matched.paramKind === 'precisionScale') {
    const parts = params.split(',').map((p) => p.trim());
    return {
      base: matched.value,
      length: '',
      precision: parts[0] || matched.defaultPrecision || '10',
      scale: parts[1] ?? matched.defaultScale ?? '2',
      isCustom: false,
    };
  }

  return { base: matched.value, length: '', precision: '', scale: '', isCustom: false };
}

export function formatDataType(
  base: string,
  length: string,
  precision: string,
  scale: string,
  engine: DbEngine,
): string {
  const catalog = getDataTypeCatalog(engine);
  const opt = catalog.find((o) => o.value === base);
  if (!opt) return base.trim();
  if (opt.paramKind === 'length') {
    const len = length.trim();
    return len ? `${opt.value}(${len})` : opt.value;
  }
  if (opt.paramKind === 'precisionScale') {
    const p = precision.trim();
    const s = scale.trim();
    if (p && s) return `${opt.value}(${p},${s})`;
    if (p) return `${opt.value}(${p})`;
    return opt.value;
  }
  return opt.value;
}

export function tableKey(schema: string, name: string): string {
  return `${schema}.${name}`;
}

function normalizeFkAction(raw?: string | null): ForeignKeyAction {
  const upper = (raw ?? 'NO ACTION').trim().replace(/_/g, ' ').toUpperCase();
  if (upper === 'CASCADE') return 'CASCADE';
  if (upper === 'SET NULL') return 'SET NULL';
  if (upper === 'RESTRICT') return 'RESTRICT';
  if (upper === 'SET DEFAULT') return 'SET DEFAULT';
  return 'NO ACTION';
}

function stripLeadingCheck(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 5 && trimmed.slice(0, 5).toUpperCase() === 'CHECK') {
    const rest = trimmed.slice(5);
    if (rest.length === 0 || /^\s|\(/.test(rest)) {
      return rest.trim();
    }
  }
  return trimmed;
}

export function tableDefinitionToSpec(def: TableDefinition): TableSpec {
  let primaryKeyName: string | null = null;
  const checkConstraints: CheckConstraintSpec[] = [];
  const uniqueConstraints: UniqueConstraintSpec[] = [];
  const uniqueConstraintNames = new Set<string>();
  const singleColUniques = new Set<string>();

  for (const con of def.constraints) {
    const ctype = con.constraintType.trim().toUpperCase();
    if (ctype === 'PRIMARY KEY') {
      primaryKeyName = con.name;
    } else if (ctype === 'CHECK' && con.definition) {
      checkConstraints.push({
        name: con.name,
        expression: stripLeadingCheck(con.definition),
      });
    } else if (ctype === 'UNIQUE' && con.columns.length > 0) {
      uniqueConstraintNames.add(con.name);
      if (con.columns.length === 1) {
        singleColUniques.add(con.columns[0]);
      }
      uniqueConstraints.push({
        name: con.name,
        columns: [...con.columns],
      });
    }
  }

  const foreignKeys: ForeignKeySpec[] = [];
  for (const fk of def.foreignKeys) {
    const existing = foreignKeys.find((item) => item.name === fk.name);
    if (existing) {
      existing.sourceColumns.push(fk.sourceColumn);
      existing.targetColumns.push(fk.targetColumn);
    } else {
      foreignKeys.push({
        name: fk.name,
        sourceColumns: [fk.sourceColumn],
        targetSchema: fk.targetSchema,
        targetTable: fk.targetTable,
        targetColumns: [fk.targetColumn],
        onDelete: normalizeFkAction(fk.onDelete),
        onUpdate: normalizeFkAction(fk.onUpdate),
      });
    }
  }

  const indexes: IndexSpec[] = def.indexes
    .filter((ix) => !ix.isPrimary && !uniqueConstraintNames.has(ix.name))
    .map((ix) => ({
      name: ix.name,
      columns: [...ix.columns],
      isUnique: ix.isUnique,
      indexType: ix.indexType ?? null,
    }));

  const pkSet = new Set(def.primaryKey);

  const columns: ColumnSpec[] = def.columns.map((c) => {
    const isSerial =
      c.identityGeneration === 'serial' ||
      isPgSerialType(c.dataType) ||
      (c.defaultValue?.toLowerCase().startsWith('nextval(') ?? false);
    const identityStrategy: IdentityStrategy | null = c.isIdentity
      ? c.identityGeneration ?? (isSerial ? 'serial' : 'byDefault')
      : null;

    return {
      name: c.name,
      originalName: c.name,
      dataType: c.dataType,
      isNullable: c.isNullable,
      defaultValue: c.defaultValue ?? null,
      isPrimaryKey: c.isPrimaryKey || pkSet.has(c.name),
      isIdentity: c.isIdentity,
      identityStrategy,
      isUnique: singleColUniques.has(c.name),
      comment: c.comment ?? null,
      ordinalPosition: c.ordinalPosition,
    };
  });

  const primaryKey =
    def.primaryKey.length > 0
      ? [...def.primaryKey]
      : columns.filter((c) => c.isPrimaryKey).map((c) => c.name);

  return {
    schema: def.schema,
    name: def.name,
    originalSchema: def.schema,
    originalName: def.name,
    columns,
    primaryKey,
    primaryKeyName,
    foreignKeys,
    indexes,
    checkConstraints,
    uniqueConstraints,
    comment: def.comment ?? null,
  };
}

export function cloneTableSpec(spec: TableSpec): TableSpec {
  return {
    ...spec,
    columns: spec.columns.map((c) => ({ ...c })),
    primaryKey: [...spec.primaryKey],
    foreignKeys: spec.foreignKeys.map((fk) => ({
      ...fk,
      sourceColumns: [...fk.sourceColumns],
      targetColumns: [...fk.targetColumns],
    })),
    indexes: spec.indexes.map((ix) => ({ ...ix, columns: [...ix.columns] })),
    checkConstraints: spec.checkConstraints.map((ck) => ({ ...ck })),
    uniqueConstraints: spec.uniqueConstraints.map((uq) => ({
      ...uq,
      columns: [...uq.columns],
    })),
  };
}

export function createEmptyTableSpec(
  engine: DbEngine,
  schema: string,
  name = 'new_table',
): TableSpec {
  const defaultSchema = schema || (engine === 'mssql' ? 'dbo' : 'public');
  return {
    schema: defaultSchema,
    name,
    originalSchema: null,
    originalName: null,
    columns: [
      {
        name: 'id',
        originalName: null,
        dataType: engine === 'mssql' ? 'int' : 'integer',
        isNullable: false,
        defaultValue: null,
        isPrimaryKey: true,
        isIdentity: true,
        identityStrategy: engine === 'mssql' ? 'identity' : 'always',
        isUnique: false,
        comment: null,
        ordinalPosition: 1,
      },
    ],
    primaryKey: ['id'],
    primaryKeyName: null,
    foreignKeys: [],
    indexes: [],
    checkConstraints: [],
    uniqueConstraints: [],
    comment: null,
  };
}

export function normalizeSpecForCompare(spec: TableSpec): string {
  const normalized = {
    schema: spec.schema.trim(),
    name: spec.name.trim(),
    comment: (spec.comment ?? '').trim() || null,
    columns: spec.columns.map((c) => ({
      name: c.name.trim(),
      originalName: c.originalName ?? null,
      dataType: c.dataType.trim().toLowerCase(),
      isNullable: c.isNullable,
      defaultValue: (c.defaultValue ?? '').trim() || null,
      isPrimaryKey: c.isPrimaryKey,
      isIdentity: c.isIdentity,
      identityStrategy: c.isIdentity ? (c.identityStrategy ?? 'always') : null,
      isUnique: c.isUnique,
      comment: (c.comment ?? '').trim() || null,
    })),
    primaryKey: spec.primaryKey.map((p) => p.trim()),
    foreignKeys: spec.foreignKeys.map((fk) => ({
      name: fk.name.trim(),
      sourceColumns: fk.sourceColumns,
      targetSchema: fk.targetSchema.trim(),
      targetTable: fk.targetTable.trim(),
      targetColumns: fk.targetColumns,
      onDelete: fk.onDelete,
      onUpdate: fk.onUpdate,
    })),
    indexes: spec.indexes.map((ix) => ({
      name: ix.name.trim(),
      columns: ix.columns,
      isUnique: ix.isUnique,
    })),
    checkConstraints: spec.checkConstraints.map((ck) => ({
      name: ck.name.trim(),
      expression: ck.expression.trim(),
    })),
    uniqueConstraints: spec.uniqueConstraints.map((uq) => ({
      name: uq.name.trim(),
      columns: uq.columns,
    })),
  };
  return JSON.stringify(normalized);
}

export function areTableSpecsEqual(a: TableSpec, b: TableSpec): boolean {
  return normalizeSpecForCompare(a) === normalizeSpecForCompare(b);
}

export function validateTableSpec(
  spec: TableSpec,
  t: (key: string, params?: Record<string, string | number>) => string,
): string[] {
  const errors: string[] = [];
  if (!spec.schema.trim()) errors.push(t('designer.errSchemaRequired'));
  if (!spec.name.trim()) errors.push(t('designer.errTableNameRequired'));
  if (spec.columns.length === 0) errors.push(t('designer.errAtLeastOneColumn'));

  const seenCols = new Set<string>();
  for (const col of spec.columns) {
    const cname = col.name.trim();
    if (!cname) {
      errors.push(t('designer.errColumnNameRequired'));
      continue;
    }
    if (seenCols.has(cname.toLowerCase())) {
      errors.push(t('designer.errDuplicateColumn', { name: cname }));
    }
    seenCols.add(cname.toLowerCase());
    if (!col.dataType.trim()) {
      errors.push(t('designer.errDataTypeRequired', { name: cname }));
    }
  }

  for (const fk of spec.foreignKeys) {
    if (!fk.name.trim()) errors.push(t('designer.errFkNameRequired'));
    if (fk.sourceColumns.length === 0 || !fk.sourceColumns[0]) {
      errors.push(t('designer.errFkSourceRequired', { name: fk.name || '?' }));
    }
    if (!fk.targetTable.trim() || fk.targetColumns.length === 0 || !fk.targetColumns[0]) {
      errors.push(t('designer.errFkTargetRequired', { name: fk.name || '?' }));
    }
  }

  for (const ix of spec.indexes) {
    if (!ix.name.trim()) errors.push(t('designer.errIndexNameRequired'));
    if (ix.columns.length === 0) {
      errors.push(t('designer.errIndexColumnsRequired', { name: ix.name || '?' }));
    }
  }

  for (const ck of spec.checkConstraints) {
    if (!ck.name.trim()) errors.push(t('designer.errCheckNameRequired'));
    if (!ck.expression.trim()) {
      errors.push(t('designer.errCheckExprRequired', { name: ck.name || '?' }));
    }
  }

  return errors;
}

export function generateFkName(
  sourceTable: string,
  sourceCol: string,
  targetTable: string,
): string {
  const clean = (s: string) => s.trim().replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24);
  return `fk_${clean(sourceTable)}_${clean(sourceCol)}_${clean(targetTable)}`;
}
