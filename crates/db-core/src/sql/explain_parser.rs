use crate::error::DbError;
use crate::models::{DbEngine, ExplainNode, ExplainResult};

/// Parses PostgreSQL `EXPLAIN (FORMAT JSON)` / `EXPLAIN (ANALYZE, FORMAT JSON)` output
/// into a unified `ExplainResult` tree.
pub fn parse_pg_explain_json(raw_json: &str) -> Result<ExplainResult, DbError> {
    let parsed: serde_json::Value = serde_json::from_str(raw_json)
        .map_err(|e| DbError::Internal(format!("Failed to parse PostgreSQL EXPLAIN JSON: {e}")))?;

    let mut nodes = Vec::new();
    let mut planning_time_ms = None;
    let mut execution_time_ms = None;

    if let Some(arr) = parsed.as_array() {
        for item in arr {
            if let Some(pt) = item.get("Planning Time").and_then(|v| v.as_f64()) {
                planning_time_ms = Some(pt);
            }
            if let Some(et) = item.get("Execution Time").and_then(|v| v.as_f64()) {
                execution_time_ms = Some(et);
            }
            if let Some(plan) = item.get("Plan") {
                nodes.push(parse_pg_plan_node(plan));
            }
        }
    }

    Ok(ExplainResult {
        engine: DbEngine::Postgres,
        format: "json".to_string(),
        raw_plan: raw_json.to_string(),
        nodes,
        planning_time_ms,
        execution_time_ms,
    })
}

fn parse_pg_plan_node(val: &serde_json::Value) -> ExplainNode {
    let node_type = val
        .get("Node Type")
        .and_then(|v| v.as_str())
        .unwrap_or("Plan")
        .to_string();
    let relation_name = val
        .get("Relation Name")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let index_name = val
        .get("Index Name")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let startup_cost = val.get("Startup Cost").and_then(|v| v.as_f64());
    let total_cost = val.get("Total Cost").and_then(|v| v.as_f64());
    let plan_rows = val.get("Plan Rows").and_then(|v| v.as_f64());
    let actual_rows = val.get("Actual Rows").and_then(|v| v.as_f64());
    let actual_time_ms = val.get("Actual Total Time").and_then(|v| v.as_f64());
    let filter = val
        .get("Filter")
        .or_else(|| val.get("Index Cond"))
        .or_else(|| val.get("Hash Cond"))
        .or_else(|| val.get("Join Filter"))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let mut extra_parts = Vec::new();
    if let Some(join_type) = val.get("Join Type").and_then(|v| v.as_str()) {
        extra_parts.push(format!("Join: {join_type}"));
    }
    if let Some(strategy) = val.get("Strategy").and_then(|v| v.as_str()) {
        extra_parts.push(format!("Strategy: {strategy}"));
    }
    if let Some(loops) = val.get("Actual Loops").and_then(|v| v.as_f64()) {
        extra_parts.push(format!("Loops: {loops}"));
    }
    let extra = if extra_parts.is_empty() {
        None
    } else {
        Some(extra_parts.join(" • "))
    };

    let children = val
        .get("Plans")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(parse_pg_plan_node).collect())
        .unwrap_or_default();

    ExplainNode {
        node_type,
        relation_name,
        index_name,
        startup_cost,
        total_cost,
        plan_rows,
        actual_rows,
        actual_time_ms,
        filter,
        extra,
        children,
    }
}

/// Parses SQL Server `SHOWPLAN_XML` output into a hierarchical `ExplainNode` tree
/// by extracting `<RelOp ...>` operators and nested object/index metadata without external XML crates.
pub fn parse_mssql_showplan_xml(raw_xml: &str) -> ExplainResult {
    let nodes = extract_relop_tree(raw_xml);
    ExplainResult {
        engine: DbEngine::Mssql,
        format: "xml".to_string(),
        raw_plan: raw_xml.to_string(),
        nodes,
        planning_time_ms: None,
        execution_time_ms: None,
    }
}

fn extract_relop_tree(xml: &str) -> Vec<ExplainNode> {
    let mut stack: Vec<ExplainNode> = Vec::new();
    let mut roots: Vec<ExplainNode> = Vec::new();
    let bytes = xml.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        if bytes[i] == b'<' {
            let Some(rel_end) = xml[i..].find('>') else {
                break;
            };
            let tag = &xml[i + 1..i + rel_end];
            let trimmed = tag.trim();

            if trimmed.starts_with("RelOp ") || trimmed == "RelOp" {
                let self_closing = trimmed.ends_with('/');
                let physical_op = extract_xml_attr(trimmed, "PhysicalOp")
                    .unwrap_or_else(|| "RelOp".to_string());
                let logical_op = extract_xml_attr(trimmed, "LogicalOp");
                let total_cost = extract_xml_attr(trimmed, "EstimatedTotalSubtreeCost")
                    .and_then(|s| s.parse::<f64>().ok());
                let plan_rows = extract_xml_attr(trimmed, "EstimateRows")
                    .and_then(|s| s.parse::<f64>().ok());
                let est_cpu = extract_xml_attr(trimmed, "EstimateCPU");
                let est_io = extract_xml_attr(trimmed, "EstimateIO");

                let mut extra_parts = Vec::new();
                if let Some(lo) = logical_op {
                    if lo != physical_op {
                        extra_parts.push(format!("Logical: {lo}"));
                    }
                }
                if let Some(cpu) = est_cpu {
                    extra_parts.push(format!("CPU: {cpu}"));
                }
                if let Some(io) = est_io {
                    extra_parts.push(format!("IO: {io}"));
                }

                let node = ExplainNode {
                    node_type: physical_op,
                    relation_name: None,
                    index_name: None,
                    startup_cost: None,
                    total_cost,
                    plan_rows,
                    actual_rows: None,
                    actual_time_ms: None,
                    filter: None,
                    extra: if extra_parts.is_empty() {
                        None
                    } else {
                        Some(extra_parts.join(" • "))
                    },
                    children: Vec::new(),
                };

                if self_closing {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(node);
                    } else {
                        roots.push(node);
                    }
                } else {
                    stack.push(node);
                }
            } else if trimmed.starts_with("/RelOp") {
                if let Some(finished) = stack.pop() {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(finished);
                    } else {
                        roots.push(finished);
                    }
                }
            } else if trimmed.starts_with("Object ") {
                if let Some(current) = stack.last_mut() {
                    if current.relation_name.is_none() {
                        let schema = extract_xml_attr(trimmed, "Schema");
                        let table = extract_xml_attr(trimmed, "Table");
                        current.relation_name = match (schema, table) {
                            (Some(s), Some(t)) => Some(format!("{s}.{t}")),
                            (None, Some(t)) => Some(t),
                            _ => None,
                        };
                    }
                    if current.index_name.is_none() {
                        current.index_name = extract_xml_attr(trimmed, "Index");
                    }
                }
            } else if trimmed.starts_with("RunTimeCountersPerThread ") {
                if let Some(current) = stack.last_mut() {
                    if let Some(rows) = extract_xml_attr(trimmed, "ActualRows")
                        .and_then(|s| s.parse::<f64>().ok())
                    {
                        current.actual_rows = Some(current.actual_rows.unwrap_or(0.0) + rows);
                    }
                    if let Some(ms) = extract_xml_attr(trimmed, "ActualElapsedms")
                        .and_then(|s| s.parse::<f64>().ok())
                    {
                        current.actual_time_ms = Some(ms);
                    }
                }
            }

            i += rel_end + 1;
        } else {
            i += 1;
        }
    }

    while let Some(node) = stack.pop() {
        roots.push(node);
    }

    roots
}

fn extract_xml_attr(tag: &str, attr_name: &str) -> Option<String> {
    let needle = format!("{attr_name}=\"");
    let pos = tag.find(&needle)?;
    let start = pos + needle.len();
    let end = tag[start..].find('"')?;
    Some(
        tag[start..start + end]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&")
            .replace("&quot;", "\""),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_postgres_explain_json() {
        let json = r#"[
          {
            "Plan": {
              "Node Type": "Hash Join",
              "Join Type": "Inner",
              "Startup Cost": 1.05,
              "Total Cost": 25.50,
              "Plan Rows": 100,
              "Actual Rows": 95,
              "Actual Total Time": 0.84,
              "Hash Cond": "(a.id = b.a_id)",
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Relation Name": "students",
                  "Startup Cost": 0.0,
                  "Total Cost": 12.0,
                  "Plan Rows": 100
                }
              ]
            },
            "Planning Time": 0.12,
            "Execution Time": 0.91
          }
        ]"#;

        let res = parse_pg_explain_json(json).unwrap();
        assert_eq!(res.engine, DbEngine::Postgres);
        assert_eq!(res.nodes.len(), 1);
        assert_eq!(res.nodes[0].node_type, "Hash Join");
        assert_eq!(res.nodes[0].children.len(), 1);
        assert_eq!(
            res.nodes[0].children[0].relation_name.as_deref(),
            Some("students")
        );
        assert_eq!(res.planning_time_ms, Some(0.12));
        assert_eq!(res.execution_time_ms, Some(0.91));
    }

    #[test]
    fn parses_mssql_showplan_xml() {
        let xml = r#"
        <ShowPlanXML>
          <RelOp PhysicalOp="Nested Loops" LogicalOp="Inner Join" EstimateRows="42" EstimatedTotalSubtreeCost="0.015">
            <NestedLoops>
              <RelOp PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="10" EstimatedTotalSubtreeCost="0.003">
                <IndexScan>
                  <Object Schema="[dbo]" Table="[Students]" Index="[PK_Students]" />
                </IndexScan>
              </RelOp>
            </NestedLoops>
          </RelOp>
        </ShowPlanXML>
        "#;

        let res = parse_mssql_showplan_xml(xml);
        assert_eq!(res.engine, DbEngine::Mssql);
        assert_eq!(res.nodes.len(), 1);
        assert_eq!(res.nodes[0].node_type, "Nested Loops");
        assert_eq!(res.nodes[0].children.len(), 1);
        assert_eq!(res.nodes[0].children[0].node_type, "Clustered Index Scan");
        assert_eq!(
            res.nodes[0].children[0].relation_name.as_deref(),
            Some("[dbo].[Students]")
        );
        assert_eq!(
            res.nodes[0].children[0].index_name.as_deref(),
            Some("[PK_Students]")
        );
    }
}
