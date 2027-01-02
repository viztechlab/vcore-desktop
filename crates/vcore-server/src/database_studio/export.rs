//! Atomic streaming file exporter for CSV, JSON, JSONL, and SQL INSERTs.
//! Writes to a temporary `.vcore-part-*` sibling file and renames only on success.
use anyhow::{bail, ensure, Result};
use serde_json::Value;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};

pub(super) const MAX_EXPORT_ROWS: usize = 500_000;

#[derive(Clone, Copy)]
pub(super) enum ExportFormat {
    Csv,
    Json,
    Jsonl,
    Sql,
}

impl ExportFormat {
    pub(super) fn parse(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "csv" => Ok(Self::Csv),
            "json" => Ok(Self::Json),
            "jsonl" | "ndjson" => Ok(Self::Jsonl),
            "sql" => Ok(Self::Sql),
            _ => bail!("Unsupported streaming export format: {s}"),
        }
    }
}

pub(super) struct ExportWriter {
    target: PathBuf,
    temp: PathBuf,
    writer: Option<BufWriter<File>>,
    format: ExportFormat,
    columns: Vec<String>,
    table_name: String,
    quote_char: char,
    escape_formulae: bool,
    header_written: bool,
    rows_written: usize,
    finished: bool,
}

impl ExportWriter {
    pub(super) fn new(
        target_path: &Path,
        format: ExportFormat,
        table_name: &str,
        dialect: &str,
        escape_formulae: bool,
    ) -> Result<Self> {
        ensure!(target_path.is_absolute(), "Export path must be absolute.");
        let parent = target_path
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Invalid export directory."))?;
        std::fs::create_dir_all(parent)?;
        let stem = target_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("export");
        let temp = parent.join(format!(
            ".vcore-part-{}-{}-{}",
            std::process::id(),
            vcore_core::new_uuid_v7(),
            stem
        ));
        let file = File::create(&temp)?;
        let quote_char = if dialect == "mysql" { '`' } else { '"' };
        Ok(Self {
            target: target_path.to_path_buf(),
            temp,
            writer: Some(BufWriter::with_capacity(64 * 1024, file)),
            format,
            columns: Vec::new(),
            table_name: if table_name.trim().is_empty() {
                "exported_rows".to_string()
            } else {
                table_name.trim().to_string()
            },
            quote_char,
            escape_formulae,
            header_written: false,
            rows_written: 0,
            finished: false,
        })
    }

    pub(super) fn set_columns(&mut self, cols: Vec<String>) -> Result<()> {
        if self.header_written {
            return Ok(());
        }
        self.columns = cols;
        let w = self.writer.as_mut().unwrap();
        match self.format {
            ExportFormat::Csv => {
                for (i, c) in self.columns.iter().enumerate() {
                    if i > 0 {
                        w.write_all(b",")?;
                    }
                    write_csv_field(w, c, false)?;
                }
                w.write_all(b"\n")?;
            }
            ExportFormat::Json => {
                w.write_all(b"[\n")?;
            }
            ExportFormat::Jsonl | ExportFormat::Sql => {}
        }
        self.header_written = true;
        Ok(())
    }

    pub(super) fn write_row(&mut self, values: &[Value]) -> Result<()> {
        ensure!(
            self.rows_written < MAX_EXPORT_ROWS,
            "Streaming export reached the {MAX_EXPORT_ROWS} row safety cap."
        );
        if !self.header_written {
            let synthetic = (0..values.len())
                .map(|i| format!("col_{}", i + 1))
                .collect();
            self.set_columns(synthetic)?;
        }
        let w = self.writer.as_mut().unwrap();
        match self.format {
            ExportFormat::Csv => {
                for (i, v) in values.iter().enumerate() {
                    if i > 0 {
                        w.write_all(b",")?;
                    }
                    let text = cell_to_text(v);
                    write_csv_field(w, &text, self.escape_formulae)?;
                }
                w.write_all(b"\n")?;
            }
            ExportFormat::Json => {
                if self.rows_written > 0 {
                    w.write_all(b",\n")?;
                }
                let mut obj = serde_json::Map::with_capacity(self.columns.len());
                for (i, v) in values.iter().enumerate() {
                    let key = self
                        .columns
                        .get(i)
                        .cloned()
                        .unwrap_or_else(|| format!("col_{}", i + 1));
                    obj.insert(key, v.clone());
                }
                serde_json::to_writer(&mut *w, &Value::Object(obj))?;
            }
            ExportFormat::Jsonl => {
                let mut obj = serde_json::Map::with_capacity(self.columns.len());
                for (i, v) in values.iter().enumerate() {
                    let key = self
                        .columns
                        .get(i)
                        .cloned()
                        .unwrap_or_else(|| format!("col_{}", i + 1));
                    obj.insert(key, v.clone());
                }
                serde_json::to_writer(&mut *w, &Value::Object(obj))?;
                w.write_all(b"\n")?;
            }
            ExportFormat::Sql => {
                let q = self.quote_char;
                let tbl = quote_ident(&self.table_name, q);
                let cols = self
                    .columns
                    .iter()
                    .map(|c| quote_ident(c, q))
                    .collect::<Vec<_>>()
                    .join(", ");
                let vals = values
                    .iter()
                    .map(sql_literal)
                    .collect::<Vec<_>>()
                    .join(", ");
                writeln!(w, "INSERT INTO {tbl} ({cols}) VALUES ({vals});")?;
            }
        }
        self.rows_written += 1;
        Ok(())
    }

    pub(super) fn finish(mut self) -> Result<(PathBuf, usize, u64)> {
        if let Some(mut w) = self.writer.take() {
            if matches!(self.format, ExportFormat::Json) {
                if !self.header_written {
                    w.write_all(b"[]\n")?;
                } else {
                    w.write_all(b"\n]\n")?;
                }
            }
            w.flush()?;
        }
        let bytes = std::fs::metadata(&self.temp)?.len();
        if self.target.exists() {
            let _ = std::fs::remove_file(&self.target);
        }
        std::fs::rename(&self.temp, &self.target)?;
        self.finished = true;
        Ok((self.target.clone(), self.rows_written, bytes))
    }
}

impl Drop for ExportWriter {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.writer.take();
            let _ = std::fs::remove_file(&self.temp);
        }
    }
}

fn quote_ident(name: &str, q: char) -> String {
    let escaped = name.replace(q, &format!("{q}{q}"));
    format!("{q}{escaped}{q}")
}

fn cell_to_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Object(map) => {
            if let Some(n) = map.get("blob").and_then(Value::as_u64) {
                format!("BLOB ({n} bytes)")
            } else if map.get("binary").is_some() {
                "Binary".to_string()
            } else {
                serde_json::to_string(v).unwrap_or_default()
            }
        }
        _ => serde_json::to_string(v).unwrap_or_default(),
    }
}

fn sql_literal(v: &Value) -> String {
    match v {
        Value::Null => "NULL".to_string(),
        Value::Bool(b) => if *b { "1" } else { "0" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        _ => format!("'{}'", cell_to_text(v).replace('\'', "''")),
    }
}

fn write_csv_field<W: Write>(w: &mut W, raw: &str, escape_formulae: bool) -> Result<()> {
    let needs_prefix = escape_formulae
        && raw
            .chars()
            .next()
            .is_some_and(|c| matches!(c, '=' | '+' | '-' | '@' | '\t' | '\r'));
    let s: std::borrow::Cow<'_, str> = if needs_prefix {
        std::borrow::Cow::Owned(format!("'{raw}"))
    } else {
        std::borrow::Cow::Borrowed(raw)
    };
    if s.contains([',', '"', '\n', '\r']) {
        w.write_all(b"\"")?;
        for ch in s.chars() {
            if ch == '"' {
                w.write_all(b"\"\"")?;
            } else {
                let mut buf = [0u8; 4];
                w.write_all(ch.encode_utf8(&mut buf).as_bytes())?;
            }
        }
        w.write_all(b"\"")?;
    } else {
        w.write_all(s.as_bytes())?;
    }
    Ok(())
}
