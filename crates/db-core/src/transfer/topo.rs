use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use crate::models::TableDefinition;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopoSortResult {
    pub ordered_indices: Vec<usize>,
    pub has_cycles: bool,
    pub cycle_tables: Vec<String>,
}

/// Topologically sorts tables by `FOREIGN KEY` dependencies so that parent (referenced)
/// tables appear BEFORE child (referencing) tables.
///
/// - Self-referencing FKs are ignored for ordering.
/// - FKs targeting tables outside the provided slice are ignored.
/// - Deterministic alphabetical tie-breaking by `(schema, name)`.
/// - If cycles exist (e.g. `A -> B` and `B -> A`), remaining cycle tables are appended
///   in alphabetical order and `has_cycles = true` is reported so callers can defer FK constraints.
pub fn topological_sort_tables(tables: &[TableDefinition]) -> TopoSortResult {
    let n = tables.len();
    if n == 0 {
        return TopoSortResult {
            ordered_indices: Vec::new(),
            has_cycles: false,
            cycle_tables: Vec::new(),
        };
    }

    let key_of = |schema: &str, name: &str| (schema.to_lowercase(), name.to_lowercase());
    let mut key_to_idx: HashMap<(String, String), usize> = HashMap::with_capacity(n);
    for (idx, t) in tables.iter().enumerate() {
        key_to_idx.insert(key_of(&t.schema, &t.name), idx);
    }

    // Edge parent -> child (parent must come before child).
    let mut adj: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); n];
    let mut in_degree: Vec<usize> = vec![0; n];

    for (child_idx, t) in tables.iter().enumerate() {
        for fk in &t.foreign_keys {
            let target_key = key_of(&fk.target_schema, &fk.target_table);
            if let Some(&parent_idx) = key_to_idx.get(&target_key) {
                if parent_idx != child_idx && adj[parent_idx].insert(child_idx) {
                    in_degree[child_idx] += 1;
                }
            }
        }
    }

    // Use a BTreeMap keyed by (schema, name, idx) for deterministic alphabetical order.
    let mut ready: BTreeMap<(String, String, usize), usize> = BTreeMap::new();
    for (idx, &deg) in in_degree.iter().enumerate() {
        if deg == 0 {
            let t = &tables[idx];
            ready.insert((t.schema.to_lowercase(), t.name.to_lowercase(), idx), idx);
        }
    }

    let mut ordered = Vec::with_capacity(n);
    let mut queue: VecDeque<usize> = VecDeque::new();

    while !ready.is_empty() {
        if let Some((_, idx)) = ready.pop_first() {
            queue.push_back(idx);
        }
        while let Some(u) = queue.pop_front() {
            ordered.push(u);
            for &v in &adj[u] {
                in_degree[v] -= 1;
                if in_degree[v] == 0 {
                    let t = &tables[v];
                    ready.insert((t.schema.to_lowercase(), t.name.to_lowercase(), v), v);
                }
            }
        }
    }

    let mut has_cycles = false;
    let mut cycle_tables = Vec::new();
    if ordered.len() < n {
        has_cycles = true;
        let placed: BTreeSet<usize> = ordered.iter().copied().collect();
        let mut remaining: Vec<usize> = (0..n).filter(|i| !placed.contains(i)).collect();
        remaining.sort_by(|&a, &b| {
            let ta = &tables[a];
            let tb = &tables[b];
            (ta.schema.to_lowercase(), ta.name.to_lowercase())
                .cmp(&(tb.schema.to_lowercase(), tb.name.to_lowercase()))
        });
        for idx in remaining {
            cycle_tables.push(format!("{}.{}", tables[idx].schema, tables[idx].name));
            ordered.push(idx);
        }
    }

    TopoSortResult {
        ordered_indices: ordered,
        has_cycles,
        cycle_tables,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ForeignKeyInfo;

    fn stub_table(name: &str, refs: &[&str]) -> TableDefinition {
        TableDefinition {
            schema: "public".to_string(),
            name: name.to_string(),
            columns: vec![],
            primary_key: vec![],
            foreign_keys: refs
                .iter()
                .enumerate()
                .map(|(i, target)| ForeignKeyInfo {
                    name: format!("fk_{name}_{target}_{i}"),
                    source_schema: "public".to_string(),
                    source_table: name.to_string(),
                    source_column: format!("{target}_id"),
                    target_schema: "public".to_string(),
                    target_table: (*target).to_string(),
                    target_column: "id".to_string(),
                    on_delete: None,
                    on_update: None,
                })
                .collect(),
            indexes: vec![],
            constraints: vec![],
            triggers: vec![],
            comment: None,
        }
    }

    #[test]
    fn sorts_parents_before_children_and_ignores_self_fk() {
        let tables = vec![
            stub_table("enrollments", &["students", "courses"]),
            stub_table("students", &["groups", "students"]), // self-FK + parent
            stub_table("courses", &["departments"]),
            stub_table("groups", &["departments"]),
            stub_table("departments", &[]),
        ];

        let res = topological_sort_tables(&tables);
        assert!(!res.has_cycles);
        assert!(res.cycle_tables.is_empty());

        let names: Vec<&str> = res
            .ordered_indices
            .iter()
            .map(|&i| tables[i].name.as_str())
            .collect();
        let pos = |n: &str| names.iter().position(|&x| x == n).unwrap();

        assert!(pos("departments") < pos("courses"));
        assert!(pos("departments") < pos("groups"));
        assert!(pos("groups") < pos("students"));
        assert!(pos("students") < pos("enrollments"));
        assert!(pos("courses") < pos("enrollments"));
    }

    #[test]
    fn detects_cycles_and_still_emits_all_tables() {
        let tables = vec![
            stub_table("dept", &["emp"]),
            stub_table("emp", &["dept"]),
            stub_table("audit_log", &[]),
        ];

        let res = topological_sort_tables(&tables);
        assert!(res.has_cycles);
        assert_eq!(res.ordered_indices.len(), 3);
        assert_eq!(res.cycle_tables.len(), 2);
        // Independent table comes first
        assert_eq!(tables[res.ordered_indices[0]].name, "audit_log");
    }
}
