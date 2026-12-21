import type { ActivitySession, DatabaseInfo, RoleInfo } from '../types/api.ts';

export type SortDirection = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  direction: SortDirection;
}

export type FilterSelections = Record<string, string[]>;

export interface RoleFilterOption {
  value: string;
  label: string;
  count: number;
}

export interface HeaderCheckboxState {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
}

export interface RangeSelectionResult<K> {
  nextSelected: Set<K>;
  nextLastClicked: K;
}

const NATURAL_OPTIONS: Intl.CollatorOptions = {
  numeric: true,
  sensitivity: 'base',
};

/**
 * Natural, case-insensitive string comparator so e.g. `db2` precedes `db10`
 * and `test-01`, `test-02`, `test-10` sort in logical numeric order.
 */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, NATURAL_OPTIONS);
}

/**
 * Compares two sortable cell values. Null/undefined values are always placed
 * at the end regardless of sort direction.
 */
export function compareValues(
  a: string | number | null | undefined,
  b: string | number | null | undefined,
  direction: SortDirection,
): number {
  const aMissing = a === null || a === undefined || a === '';
  const bMissing = b === null || b === undefined || b === '';
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  let cmp: number;
  if (typeof a === 'number' && typeof b === 'number') {
    cmp = a === b ? 0 : a < b ? -1 : 1;
  } else {
    cmp = naturalCompare(String(a), String(b));
  }
  return direction === 'asc' ? cmp : -cmp;
}

/**
 * Cycles column sort state:
 * - Three-state (default): none -> asc -> desc -> none
 * - Two-state (`allowUnsorted = false`): asc -> desc -> asc
 */
export function toggleSort<K extends string>(
  current: SortState<K> | null,
  key: K,
  allowUnsorted = true,
): SortState<K> | null {
  if (!current || current.key !== key) {
    return { key, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { key, direction: 'desc' };
  }
  return allowUnsorted ? null : { key, direction: 'asc' };
}

/**
 * Returns total count of selected filter options across all sections.
 */
export function countActiveFilters(filters: FilterSelections): number {
  let total = 0;
  for (const values of Object.values(filters)) {
    total += values.length;
  }
  return total;
}

/**
 * Checks if an item matches the free-text query across its searchable fields.
 */
function matchesQuery<T>(
  item: T,
  normalizedQuery: string,
  getSearchFields: (item: T) => Array<string | number | null | undefined>,
): boolean {
  if (!normalizedQuery) return true;
  const fields = getSearchFields(item);
  for (const field of fields) {
    if (field === null || field === undefined) continue;
    if (String(field).toLowerCase().includes(normalizedQuery)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks if an item satisfies active filter selections.
 * Semantics: OR within a single section, AND across different sections.
 */
function matchesFilters<T>(
  item: T,
  filters: FilterSelections,
  getFilterValues: (item: T, sectionId: string) => string[],
  excludeSectionId?: string,
): boolean {
  for (const [sectionId, selectedValues] of Object.entries(filters)) {
    if (sectionId === excludeSectionId || selectedValues.length === 0) {
      continue;
    }
    const itemValues = getFilterValues(item, sectionId);
    if (!itemValues.some((val) => selectedValues.includes(val))) {
      return false;
    }
  }
  return true;
}

/**
 * Filters items by free-text search query and multi-section filters
 * (OR within each section, AND between sections).
 */
export function filterItems<T>(
  items: T[],
  query: string,
  filters: FilterSelections,
  getSearchFields: (item: T) => Array<string | number | null | undefined>,
  getFilterValues: (item: T, sectionId: string) => string[],
): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  const hasFilters = countActiveFilters(filters) > 0;
  if (!normalizedQuery && !hasFilters) {
    return items;
  }
  return items.filter(
    (item) =>
      matchesQuery(item, normalizedQuery, getSearchFields) &&
      matchesFilters(item, filters, getFilterValues),
  );
}

/**
 * Computes option counts for a given filter section taking into account
 * the search query and active filters in all OTHER sections (faceted counts).
 */
export function computeFacetCounts<T>(
  items: T[],
  query: string,
  filters: FilterSelections,
  sectionId: string,
  getSearchFields: (item: T) => Array<string | number | null | undefined>,
  getFilterValues: (item: T, sectionId: string) => string[],
): Map<string, number> {
  const normalizedQuery = query.trim().toLowerCase();
  const counts = new Map<string, number>();

  for (const item of items) {
    if (!matchesQuery(item, normalizedQuery, getSearchFields)) continue;
    if (!matchesFilters(item, filters, getFilterValues, sectionId)) continue;

    const uniqueValues = new Set(getFilterValues(item, sectionId));
    for (const val of uniqueValues) {
      counts.set(val, (counts.get(val) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Returns a sorted copy of `items` using natural string sorting and numeric
 * sorting for numbers. Preserves original order when `sort` is null.
 */
export function sortItems<T, K extends string>(
  items: T[],
  sort: SortState<K> | null,
  getValue: (item: T, key: K) => string | number | null | undefined,
): T[] {
  if (!sort) return items;
  const copy = items.slice();
  copy.sort((a, b) => compareValues(getValue(a, sort.key), getValue(b, sort.key), sort.direction));
  return copy;
}

/**
 * Removes any selected keys that are no longer visible or no longer eligible
 * for bulk actions (e.g. hidden by filter, system/protected, or current session).
 */
export function pruneSelection<K>(
  selected: ReadonlySet<K>,
  visibleSelectableKeys: Iterable<K>,
): Set<K> {
  if (selected.size === 0) return new Set<K>();
  const allowed = new Set<K>(visibleSelectableKeys);
  const next = new Set<K>();
  for (const key of selected) {
    if (allowed.has(key)) {
      next.add(key);
    }
  }
  return next;
}

/**
 * Computes whether the header "select all" checkbox should be checked,
 * indeterminate, or disabled based on visible selectable rows.
 */
export function getHeaderCheckboxState<K>(
  selected: ReadonlySet<K>,
  visibleSelectableKeys: K[],
): HeaderCheckboxState {
  if (visibleSelectableKeys.length === 0) {
    return { checked: false, indeterminate: false, disabled: true };
  }
  let count = 0;
  for (const key of visibleSelectableKeys) {
    if (selected.has(key)) count++;
  }
  if (count === 0) {
    return { checked: false, indeterminate: false, disabled: false };
  }
  if (count === visibleSelectableKeys.length) {
    return { checked: true, indeterminate: false, disabled: false };
  }
  return { checked: false, indeterminate: true, disabled: false };
}

/**
 * Toggles all visible selectable keys: selects all if any are unselected,
 * otherwise clears all visible selectable keys.
 */
export function toggleSelectAllVisible<K>(
  selected: ReadonlySet<K>,
  visibleSelectableKeys: K[],
): Set<K> {
  const state = getHeaderCheckboxState(selected, visibleSelectableKeys);
  if (state.disabled) return new Set<K>();
  if (state.checked) {
    const next = new Set<K>(selected);
    for (const key of visibleSelectableKeys) {
      next.delete(key);
    }
    return next;
  }
  const next = new Set<K>(selected);
  for (const key of visibleSelectableKeys) {
    next.add(key);
  }
  return next;
}

/**
 * Applies single click or Shift+Click range selection over ordered rows,
 * skipping any rows that are not in `selectableSet`.
 */
export function applyRangeSelection<K>(opts: {
  orderedKeys: K[];
  selectableSet: ReadonlySet<K>;
  currentSelected: ReadonlySet<K>;
  clickedKey: K;
  lastClickedKey: K | null;
  shiftKey: boolean;
}): RangeSelectionResult<K> {
  const { orderedKeys, selectableSet, currentSelected, clickedKey, lastClickedKey, shiftKey } =
    opts;

  if (!selectableSet.has(clickedKey)) {
    return {
      nextSelected: new Set<K>(currentSelected),
      nextLastClicked: lastClickedKey ?? clickedKey,
    };
  }

  const nextSelected = new Set<K>(currentSelected);
  const shouldSelect = !currentSelected.has(clickedKey);

  if (shiftKey && lastClickedKey !== null && lastClickedKey !== clickedKey) {
    const startIdx = orderedKeys.indexOf(lastClickedKey);
    const endIdx = orderedKeys.indexOf(clickedKey);
    if (startIdx !== -1 && endIdx !== -1) {
      const from = Math.min(startIdx, endIdx);
      const to = Math.max(startIdx, endIdx);
      for (let i = from; i <= to; i++) {
        const key = orderedKeys[i];
        if (!selectableSet.has(key)) continue;
        if (shouldSelect) {
          nextSelected.add(key);
        } else {
          nextSelected.delete(key);
        }
      }
      return { nextSelected, nextLastClicked: clickedKey };
    }
  }

  if (shouldSelect) {
    nextSelected.add(clickedKey);
  } else {
    nextSelected.delete(clickedKey);
  }
  return { nextSelected, nextLastClicked: clickedKey };
}

/**
 * Validates the safety confirmation input for bulk destructive actions.
 * When fewer than 2 items are affected, confirmation text is not required.
 * Otherwise, accepts the exact count or the word DELETE / УДАЛИТЬ.
 */
export function isBulkConfirmValid(input: string, itemCount: number): boolean {
  if (itemCount < 2) return true;
  const normalized = input.trim().toUpperCase();
  if (!normalized) return false;
  return (
    normalized === String(itemCount) ||
    normalized === 'DELETE' ||
    normalized === 'УДАЛИТЬ'
  );
}

/**
 * Helper determining whether a database row can be dropped by the current user.
 */
export function canDropDatabase(
  db: Pick<DatabaseInfo, 'isSystem' | 'isOwner'>,
  caps?: { isAdmin?: boolean; canDropAnyDb?: boolean } | null,
): boolean {
  if (db.isSystem) return false;
  return Boolean(db.isOwner || caps?.isAdmin || caps?.canDropAnyDb);
}

/**
 * Helper determining whether a role/login row can be deleted.
 */
export function canDeleteRole(
  role: Pick<RoleInfo, 'isDeletable' | 'isSystem'>,
): boolean {
  return role.isDeletable !== false && !role.isSystem;
}

/**
 * Helper determining whether a role has the dbcreator privilege.
 */
export function roleHasDbCreator(role: Pick<RoleInfo, 'isDbCreator' | 'memberOf'>): boolean {
  return (
    role.isDbCreator === true ||
    role.memberOf.some((m) => m.toLowerCase() === 'dbcreator')
  );
}

/**
 * Returns a stable numeric privilege weight for sorting roles by attributes.
 */
export function getRoleAttributeWeight(
  role: Pick<RoleInfo, 'isSuperuser' | 'isDbCreator' | 'canCreateRole' | 'canCreateDb' | 'isLogin' | 'memberOf'>,
): number {
  let weight = 0;
  if (role.isSuperuser) weight += 100;
  if (roleHasDbCreator(role)) weight += 50;
  if (role.canCreateRole) weight += 30;
  if (role.canCreateDb) weight += 15;
  if (role.isLogin) weight += 5;
  return weight;
}

/**
 * Returns canonical attribute keys for filtering roles.
 */
export function getRoleAttributeKeys(
  role: Pick<RoleInfo, 'isLogin' | 'isSuperuser' | 'isDbCreator' | 'canCreateDb' | 'canCreateRole' | 'isDeletable' | 'isSystem' | 'memberOf'>,
): string[] {
  const attrs: string[] = [];
  if (role.isLogin) attrs.push('login');
  if (role.isSuperuser) attrs.push('superuser');
  if (roleHasDbCreator(role)) attrs.push('dbcreator');
  if (role.canCreateDb) attrs.push('createdb');
  if (role.canCreateRole) attrs.push('createrole');
  if (!canDeleteRole(role)) {
    attrs.push('protected');
  } else {
    attrs.push('deletable');
  }
  return attrs;
}

/**
 * Helper determining whether an activity session can be targeted for bulk cancel/terminate.
 */
export function canSignalSession(session: Pick<ActivitySession, 'isCurrent'>): boolean {
  return !session.isCurrent;
}

/**
 * Removes or adds a single option inside a filter section immutably.
 */
export function toggleFilterOption(
  filters: FilterSelections,
  sectionId: string,
  value: string,
): FilterSelections {
  const current = filters[sectionId] ?? [];
  const exists = current.includes(value);
  const nextValues = exists ? current.filter((v) => v !== value) : [...current, value];
  const next: FilterSelections = { ...filters };
  if (nextValues.length === 0) {
    delete next[sectionId];
  } else {
    next[sectionId] = nextValues;
  }
  return next;
}

/**
 * Clears all options in a single filter section.
 */
export function clearFilterSection(
  filters: FilterSelections,
  sectionId: string,
): FilterSelections {
  if (!(sectionId in filters)) return filters;
  const next = { ...filters };
  delete next[sectionId];
  return next;
}

/**
 * Checks whether two string sets have identical members.
 */
export function setsEqual<K>(a: ReadonlySet<K>, b: ReadonlySet<K>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}
